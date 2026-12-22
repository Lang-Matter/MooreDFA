import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

let currentAuthHeaders: Record<string, string> = {};

function startTempServer(dbPath: string): RunningDebuggerServer {
  const running = startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot: join(import.meta.dir, ".."),
    dbPath,
  });
  currentAuthHeaders = { ...running.authHeaders };
  return running;
}

function post(base: string, path: string, body: unknown) {
  return fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...currentAuthHeaders },
    body: JSON.stringify(body),
  });
}

const BASE_DEFINITION = {
  name: "Structured Moore Machine",
  machineKind: "moore",
  states: [
    { id: "Q1", kind: "initial", output: "0" },
    { id: "Q2", kind: "normal", output: "0" },
    { id: "Q3", kind: "normal", output: "0" },
    { id: "Q4", kind: "accept", output: "1" },
  ],
  transitions: [
    { from: "Q1", to: "Q2", event: "start" },
    { from: "Q2", to: "Q3", event: "complete" },
    { from: "Q2", to: "Q4", event: "fail" },
  ],
};

describe("Letter F fork orchestration", () => {
  test("lists, selects, steps, snapshots, rewinds, diffs, and tracks lineage of forks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-forks-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    try {
      const compiled = await post(base, "/api/automaton/compile-definition", BASE_DEFINITION).then((r) => r.json() as Promise<any>);
      expect(compiled.ok).toBe(true);
      const sourceId = compiled.automaton.automatonId as string;
      await post(base, "/api/reverse/dispatch", { verb: "step", origin: "cli", args: { automatonId: sourceId, event: "start" } });
      const snapshot = await post(base, "/api/reverse/dispatch", {
        verb: "snapshot",
        origin: "cli",
        args: { automatonId: sourceId, branchName: "main", note: "fork root" },
      }).then((r) => r.json() as Promise<any>);
      expect(snapshot.ok).toBe(true);
      const snapshotId = snapshot.snapshot.snapshotId as string;

      const empty = await fetch(base + "/api/forks").then((r) => r.json() as Promise<any>);
      expect(empty.ok).toBe(true);
      expect(empty.forks.length).toBe(0);
      expect(empty.activeFork).toBeNull();

      const forkARes = await post(base, "/api/forks", { snapshotId, branchName: "alt-a" });
      expect(forkARes.status).toBe(201);
      const forkA = (await forkARes.json()) as any;
      expect(forkA.ok).toBe(true);
      expect(forkA.fork.branchName).toBe("alt-a");
      expect(forkA.fork.active).toBe(true);
      expect(forkA.fork.automatonId).not.toBe(sourceId);
      expect(forkA.fork.parentSnapshotId).toBe(snapshotId);
      expect(forkA.automaton.currentState).toBe("Q2");
      expect(forkA.automaton.stepCount).toBe(1);
      expect(forkA.automaton.frozen).toBe(false);
      expect(forkA.lineage.map((f: any) => f.forkId)).toEqual([forkA.fork.forkId]);

      const list = await fetch(base + "/api/forks").then((r) => r.json() as Promise<any>);
      expect(list.forks.length).toBe(1);
      expect(list.activeFork.forkId).toBe(forkA.fork.forkId);
      expect(list.forks[0].currentState).toBe("Q2");
      expect(list.forks[0].latestSnapshotId).toBeTruthy();

      const stepA = await post(base, "/api/forks/operate", {
        forkId: forkA.fork.forkId,
        action: "step",
        event: "complete",
      }).then((r) => r.json() as Promise<any>);
      expect(stepA.ok).toBe(true);
      expect(stepA.automaton.currentState).toBe("Q3");
      expect(stepA.frame.fromState).toBe("Q2");
      const source = await fetch(base + "/api/automaton/list").then((r) => r.json() as Promise<any>);
      expect(source.active.automatonId).toBe(forkA.fork.automatonId);
      const sourceRow = source.automatons.find((a: any) => a.automatonId === sourceId);
      expect(sourceRow.currentState).toBe("Q2");

      const forkBRes = await post(base, "/api/forks", { snapshotId, branchName: "alt-b", activate: false });
      const forkB = (await forkBRes.json()) as any;
      expect(forkB.fork.active).toBe(false);
      const stepB = await post(base, "/api/forks/operate", {
        forkId: forkB.fork.forkId,
        action: "step",
        event: "fail",
      }).then((r) => r.json() as Promise<any>);
      expect(stepB.automaton.currentState).toBe("Q4");

      const diff = await post(base, "/api/forks/diff", {
        forkA: forkA.fork.forkId,
        forkB: forkB.fork.forkId,
      }).then((r) => r.json() as Promise<any>);
      expect(diff.ok).toBe(true);
      expect(diff.diff.divergedAtStep).toBe(2);
      expect(diff.diff.stateA).toBe("Q3");
      expect(diff.diff.stateB).toBe("Q4");
      expect(diff.diff.identicalHistory).toBe(false);
      expect(diff.forkA.forkId).toBe(forkA.fork.forkId);
      expect(diff.forkB.forkId).toBe(forkB.fork.forkId);

      const freezeA = await post(base, "/api/forks/operate", {
        forkId: forkA.fork.forkId,
        action: "freeze",
        note: "freeze alt-a",
      }).then((r) => r.json() as Promise<any>);
      expect(freezeA.ok).toBe(true);
      expect(freezeA.snapshot.snapshotId).toBeTruthy();
      expect(freezeA.automaton.frozen).toBe(true);
      const frozenStep = await post(base, "/api/forks/operate", {
        forkId: forkA.fork.forkId,
        action: "step",
        event: "complete",
      });
      expect(frozenStep.status).toBe(400);
      const resumeA = await post(base, "/api/forks/operate", {
        forkId: forkA.fork.forkId,
        action: "resume",
      }).then((r) => r.json() as Promise<any>);
      expect(resumeA.automaton.frozen).toBe(false);
      const rewindA = await post(base, "/api/forks/operate", {
        forkId: forkA.fork.forkId,
        action: "rewind",
        stepIndex: 0,
      }).then((r) => r.json() as Promise<any>);
      expect(rewindA.automaton.currentState).toBe("Q1");
      expect(rewindA.automaton.stepCount).toBe(0);

      const nestedSnapshot = await post(base, "/api/forks/operate", {
        forkId: forkA.fork.forkId,
        action: "snapshot",
        note: "nested root",
      }).then((r) => r.json() as Promise<any>);
      expect(nestedSnapshot.ok).toBe(true);
      const nestedRes = await post(base, "/api/forks", {
        snapshotId: nestedSnapshot.snapshot.snapshotId,
        branchName: "nested",
      }).then((r) => r.json() as Promise<any>);
      expect(nestedRes.fork.parentForkId).toBe(forkA.fork.forkId);
      expect(nestedRes.fork.rootAutomatonId).toBe(sourceId);
      expect(nestedRes.lineage.map((f: any) => f.branchName)).toEqual(["alt-a", "nested"]);

      const selected = await post(base, "/api/forks/select", { branchName: "alt-b" }).then((r) => r.json() as Promise<any>);
      expect(selected.ok).toBe(true);
      expect(selected.fork.forkId).toBe(forkB.fork.forkId);
      expect(selected.activeFork.forkId).toBe(forkB.fork.forkId);

      const lineage = await post(base, "/api/forks/lineage", { forkId: nestedRes.fork.forkId }).then((r) => r.json() as Promise<any>);
      expect(lineage.lineage.map((f: any) => f.branchName)).toEqual(["alt-a", "nested"]);

      const missing = await post(base, "/api/forks/operate", { forkId: "fork-missing", action: "step" });
      expect(missing.status).toBe(400);
      const badAction = await post(base, "/api/forks/operate", { forkId: forkA.fork.forkId, action: "explode" });
      expect(badAction.status).toBe(400);

      const legacyFork = await post(base, "/api/reverse/dispatch", {
        verb: "fork",
        origin: "cli",
        args: { snapshotId, branchName: "legacy-fork" },
      }).then((r) => r.json() as Promise<any>);
      expect(legacyFork.ok).toBe(true);
      expect(legacyFork.fork.branchName).toBe("legacy-fork");
      expect(legacyFork.forkedAutomaton.automatonId).toBe(legacyFork.fork.automatonId);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
