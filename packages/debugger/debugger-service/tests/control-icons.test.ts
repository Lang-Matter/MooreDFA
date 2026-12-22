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
    { id: "Q3", kind: "accept", output: "1" },
  ],
  transitions: [
    { from: "Q1", to: "Q2", event: "start" },
    { from: "Q2", to: "Q3", event: "complete" },
  ],
};

describe("Letter K record/pause/debug/run icon controls", () => {
  test("exposes icon descriptors, wires UI buttons, and drives record/pause/debug/run actions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-controls-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    try {
      const icons = await fetch(base + "/api/control-icons").then((r) => r.json() as Promise<any>);
      expect(icons.ok).toBe(true);
      expect(icons.icons.map((icon: any) => icon.id)).toEqual(["record", "pause", "debug", "run"]);
      expect(icons.icons.map((icon: any) => icon.action)).toEqual([
        "control.record",
        "control.pause",
        "control.debug",
        "control.run",
      ]);
      for (const icon of icons.icons) {
        expect(icon.label).toBeTruthy();
        expect(icon.glyph).toBeTruthy();
        expect(icon.title).toBeTruthy();
        expect(icon.description).toBeTruthy();
      }
      expect(icons.recording.active).toBe(false);
      expect(icons.pausedBreaks).toBe(0);

      const html = await fetch(base + "/").then((r) => r.text());
      for (const id of ["btn-icon-record", "btn-icon-pause", "btn-icon-debug", "btn-icon-run"]) {
        expect(html).toContain(`id="${id}"`);
      }
      const appJs = await fetch(base + "/assets/app.js").then((r) => r.text());
      expect(appJs).toContain("bindControlIcon(\"btn-icon-record\", \"record\")");
      expect(appJs).toContain("/api/control-icons/action");

      const compiled = await post(base, "/api/automaton/compile-definition", BASE_DEFINITION).then((r) => r.json() as Promise<any>);
      const automatonId = compiled.automaton.automatonId as string;
      await post(base, "/api/reverse/dispatch", { verb: "step", origin: "cli", args: { automatonId, event: "start" } });

      const paused = await post(base, "/api/control-icons/action", { action: "pause" }).then((r) => r.json() as Promise<any>);
      expect(paused.ok).toBe(true);
      expect(paused.paused).toBe(true);
      expect(paused.automaton.frozen).toBe(true);
      const stepFrozen = await post(base, "/api/reverse/dispatch", { verb: "step", origin: "cli", args: { automatonId, event: "complete" } });
      expect(stepFrozen.status).toBe(400);

      const runningRes = await post(base, "/api/control-icons/action", { action: "run" }).then((r) => r.json() as Promise<any>);
      expect(runningRes.ok).toBe(true);
      expect(runningRes.running).toBe(true);
      expect(runningRes.automaton.frozen).toBe(false);

      const parkedBreak = await post(base, "/api/reverse/dispatch", {
        verb: "step.pause",
        origin: "cli",
        args: { automatonId, sessionId: "control-run-break", toolName: "Bash" },
      }).then((r) => r.json() as Promise<any>);
      expect(parkedBreak.break.status).toBe("paused");
      const runResolve = await post(base, "/api/control-icons/action", { action: "run" }).then((r) => r.json() as Promise<any>);
      expect(runResolve.resolvedBreak.breakId).toBe(parkedBreak.break.breakId);
      expect(runResolve.resolvedBreak.status).toBe("approved");
      const queue = await fetch(base + "/api/step/queue?paused=1").then((r) => r.json() as Promise<any>);
      expect(queue.breaks.some((b: any) => b.breakId === parkedBreak.break.breakId)).toBe(false);

      await post(base, "/api/breakpoints", { toolPattern: "^Bash$", action: "pause", reason: "control debug check" });
      const debug = await post(base, "/api/control-icons/action", { action: "debug" }).then((r) => r.json() as Promise<any>);
      expect(debug.ok).toBe(true);
      expect(debug.tab).toBe("debug");
      expect(debug.breakpoints).toBeGreaterThanOrEqual(1);
      expect(debug.pausedBreaks).toBe(0);
      expect(debug.message).toContain("Debug workbench");

      const recStart = await post(base, "/api/control-icons/action", { action: "record" }).then((r) => r.json() as Promise<any>);
      expect(recStart.ok).toBe(true);
      expect(recStart.recording.active).toBe(true);
      expect(typeof recStart.recording.startedAt).toBe("string");
      await post(base, "/api/reverse/dispatch", { verb: "step", origin: "cli", args: { automatonId, event: "complete" } });
      const recStop = await post(base, "/api/control-icons/action", { action: "record" }).then((r) => r.json() as Promise<any>);
      expect(recStop.ok).toBe(true);
      expect(recStop.recording.active).toBe(false);
      expect(typeof recStop.recording.stoppedAt).toBe("string");
      expect(recStop.image).toBeTruthy();
      expect(recStop.image.imageId).toMatch(/^img-/);
      expect(recStop.message).toContain(recStop.image.imageId);
      const images = await fetch(base + "/api/images").then((r) => r.json() as Promise<any>);
      expect(images.images.some((img: any) => img.imageId === recStop.image.imageId && img.source === "record-icon")).toBe(true);

      const iconVerb = await post(base, "/api/reverse/dispatch", {
        verb: "control.icons",
        origin: "cli",
        args: {},
      }).then((r) => r.json() as Promise<any>);
      expect(iconVerb.ok).toBe(true);
      expect(iconVerb.icons.length).toBe(4);

      const bad = await post(base, "/api/control-icons/action", { action: "explode" });
      expect(bad.status).toBe(400);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
