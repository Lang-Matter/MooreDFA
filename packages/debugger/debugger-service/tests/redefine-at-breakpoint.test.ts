import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
    { id: "Q3", kind: "accept", output: "1" },
  ],
  transitions: [
    { from: "Q1", to: "Q2", event: "start" },
    { from: "Q2", to: "Q3", event: "complete" },
  ],
};

const REDEFINED_DEFINITION = {
  name: "Structured Moore Machine",
  machineKind: "moore",
  states: [
    { id: "Q1", kind: "initial", output: "0" },
    { id: "Q2", kind: "normal", output: "0" },
    { id: "Q3", kind: "normal", output: "0" },
    { id: "Q4", kind: "accept", output: "1" },
  ],
  transitions: [
    { from: "Q1", to: "Q2", event: "1" },
    { from: "Q2", to: "Q3", event: "1" },
    { from: "Q3", to: "Q4", event: "complete" },
  ],
};

describe("Second D redefine machine at breakpoints", () => {
  test("redefines a paused automaton in place, keeps its id, updates paused breaks, and exposes HTTP + reverse verb", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-redefine-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    try {
      const compiled = await post(base, "/api/automaton/compile-definition", BASE_DEFINITION).then((r) => r.json() as Promise<any>);
      expect(compiled.ok).toBe(true);
      const automatonId = compiled.automaton.automatonId as string;
      const stepped = await post(base, "/api/reverse/dispatch", {
        verb: "step",
        origin: "cli",
        args: { automatonId, event: "start" },
      }).then((r) => r.json() as Promise<any>);
      expect(stepped.automaton.currentState).toBe("Q2");
      expect(stepped.automaton.stepCount).toBe(1);

      const paused = await post(base, "/api/reverse/dispatch", {
        verb: "step.pause",
        origin: "cli",
        args: { automatonId, sessionId: "redef-1", toolName: "Bash", stateId: "Q2" },
      }).then((r) => r.json() as Promise<any>);
      expect(paused.ok).toBe(true);
      expect(paused.break.automatonId).toBe(automatonId);
      expect(paused.break.status).toBe("paused");

      const redefined = await post(base, "/api/breakpoints/redefine", {
        breakId: paused.break.breakId,
        definition: REDEFINED_DEFINITION,
        entryState: "Q3",
      }).then((r) => r.json() as Promise<any>);
      expect(redefined.ok).toBe(true);
      expect(redefined.verb).toBe("breakpoint.redefine");
      expect(redefined.automaton.automatonId).toBe(automatonId);
      expect(redefined.automaton.name).toBe("Structured Moore Machine");
      expect(redefined.automaton.states.map((s: any) => s.id)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
      expect(redefined.automaton.currentState).toBe("Q3");
      expect(redefined.automaton.stepCount).toBe(1);
      expect(redefined.previousState).toBe("Q2");
      expect(redefined.entryState).toBe("Q3");
      expect(redefined.break.breakId).toBe(paused.break.breakId);
      expect(redefined.break.stateId).toBe("Q3");
      expect(redefined.updatedBreaks).toBe(1);
      expect(redefined.stealth.enabled).toBe(false);

      const queue = await fetch(base + "/api/step/queue?paused=1").then((r) => r.json() as Promise<any>);
      expect(queue.breaks.find((b: any) => b.breakId === paused.break.breakId).stateId).toBe("Q3");

      const nextStep = await post(base, "/api/reverse/dispatch", {
        verb: "step",
        origin: "cli",
        args: { automatonId, event: "complete" },
      }).then((r) => r.json() as Promise<any>);
      expect(nextStep.automaton.currentState).toBe("Q4");
      expect(nextStep.automaton.stepCount).toBe(2);

      const scxml = readFileSync(join(import.meta.dir, "..", "examples", "moore-agent-loop.scxml"), "utf8");
      const scxmlRedefine = await post(base, "/api/reverse/dispatch", {
        verb: "breakpoint.redefine",
        origin: "cli",
        args: { automatonId, sessionId: "redef-1", scxml },
      }).then((r) => r.json() as Promise<any>);
      expect(scxmlRedefine.ok).toBe(true);
      expect(scxmlRedefine.automaton.automatonId).toBe(automatonId);
      expect(scxmlRedefine.automaton.initialState).toBeTruthy();
      expect(scxmlRedefine.automaton.states.some((s: any) => s.id === scxmlRedefine.automaton.currentState)).toBe(true);

      const resolved = await post(base, "/api/step/resume", {
        breakId: paused.break.breakId,
        resolution: "approve",
      }).then((r) => r.json() as Promise<any>);
      expect(resolved.break.status).toBe("approved");

      const alreadyResolved = await post(base, "/api/breakpoints/redefine", {
        breakId: paused.break.breakId,
        definition: REDEFINED_DEFINITION,
      });
      expect(alreadyResolved.status).toBe(400);
      expect(await alreadyResolved.json()).toMatchObject({ ok: false });
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects redefinition without a paused break or outside enumerated options, and supports stealth background breaks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-redefine-errors-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    try {
      const noBreak = await post(base, "/api/breakpoints/redefine", { definition: REDEFINED_DEFINITION });
      expect(noBreak.status).toBe(400);
      expect(((await noBreak.json()) as any).error).toContain("No paused break");

      const active = (await fetch(base + "/api/automaton/list").then((r) => r.json() as Promise<any>)).active;
      const automatonId = active.automatonId as string;

      const invalid = await post(base, "/api/reverse/dispatch", {
        verb: "step.pause",
        origin: "cli",
        args: { automatonId, sessionId: "redef-invalid", toolName: "Bash" },
      }).then((r) => r.json() as Promise<any>);
      const bad = await post(base, "/api/breakpoints/redefine", {
        breakId: invalid.break.breakId,
        definition: {
          ...REDEFINED_DEFINITION,
          states: [
            { id: "Q1", kind: "mystery", output: "0" },
            { id: "Q4", kind: "accept", output: "1" },
          ],
        },
      });
      expect(bad.status).toBe(400);
      const badBody = (await bad.json()) as any;
      expect(badBody.ok).toBe(false);
      expect(badBody.error).toContain("enumerated options");
      await post(base, "/api/step/resume", { breakId: invalid.break.breakId, resolution: "deny" });

      await post(base, "/api/stealth", { enabled: true });
      const t0 = Date.now();
      const parked = await post(base, "/api/reverse/dispatch", {
        verb: "step.pauseAndWait",
        origin: "hook",
        args: { automatonId, sessionId: "redef-stealth", toolName: "Bash", timeoutMs: 5000 },
      }).then((r) => r.json() as Promise<any>);
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(parked.background).toBe(true);
      expect(parked.warning).toContain("Stealth mode active");
      expect(parked.break.automatonId).toBe(automatonId);

      const redefined = await post(base, "/api/breakpoints/redefine", {
        breakId: parked.break.breakId,
        definition: REDEFINED_DEFINITION,
        entryState: "Q3",
      }).then((r) => r.json() as Promise<any>);
      expect(redefined.ok).toBe(true);
      expect(redefined.automaton.currentState).toBe("Q3");
      expect(redefined.break.status).toBe("paused");
      expect(redefined.break.stateId).toBe("Q3");
      expect(redefined.stealth.enabled).toBe(true);

      const badEntry = await post(base, "/api/breakpoints/redefine", {
        breakId: parked.break.breakId,
        definition: REDEFINED_DEFINITION,
        entryState: "NOPE",
      });
      expect(badEntry.status).toBe(400);
      expect(((await badEntry.json()) as any).error).toContain("entryState");

      await post(base, "/api/step/resume", { breakId: parked.break.breakId, resolution: "deny" });
      await post(base, "/api/stealth", { enabled: false });
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
