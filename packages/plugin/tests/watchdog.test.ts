import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ThreadWatchdog } from "../opencode/lib/watchdog.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) {
    try {
      cleanup.pop()!();
    } catch {}
  }
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("ThreadWatchdog (trigger-first, poll-failsafe)", () => {
  test("records event triggers and persists ThreadTriggerState", () => {
    const dir = tempDir("moore-watchdog-");
    let now = Date.parse("2026-12-20T17:00:00.000Z");
    const wd = new ThreadWatchdog({ dataDir: dir, pollIntervalMs: 1000, stallThresholdMs: 5000, now: () => now });
    const trig = wd.noteTrigger({ type: "prompt", sessionID: "ses_a", detail: { eventId: "evt-1" } });
    expect(trig.type).toBe("prompt");
    expect(trig.source).toBe("opencode-hook");
    const state = wd.snapshot();
    expect(state.schemaVersion).toBe(1);
    expect(state.mode).toBe("trigger-primary-poll-failsafe");
    expect(state.lastTrigger?.id).toBe(trig.id);
    expect(state.triggers.length).toBe(1);
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, "thread-state.json"), "utf8"));
    expect(persisted.lastTrigger.id).toBe(trig.id);
  });

  test("external triggers raise specialist alerts for prod-support, troubleshooter, and debugger", () => {
    const dir = tempDir("moore-watchdog-roles-");
    let now = Date.parse("2026-12-20T17:00:00.000Z");
    const wd = new ThreadWatchdog({ dataDir: dir, pollIntervalMs: 1000, stallThresholdMs: 5000, now: () => now });
    wd.noteTrigger({ type: "deploy.drift", source: "prod-sync", detail: { local: "abc", main: "def" } });
    wd.noteTrigger({ type: "service.unhealthy", source: "health-trigger" });
    wd.noteTrigger({ type: "session.stalled", sessionID: "ses_b", source: "troubleshooter" });
    const roles = wd.snapshot().alerts.map((a) => a.kind).sort();
    expect(roles).toEqual(["debugger", "prod-support", "troubleshooter"]);
    expect(wd.snapshot().alerts.every((a) => a.status === "recommended")).toBe(true);
  });

  test("poll failsafe creates deduplicated alerts only when unhealthy/stalled and resolves on recovery", () => {
    const dir = tempDir("moore-watchdog-poll-");
    let now = Date.parse("2026-12-20T17:00:00.000Z");
    const wd = new ThreadWatchdog({ dataDir: dir, pollIntervalMs: 1000, stallThresholdMs: 5000, now: () => now });

    const r1 = wd.pollFailsafe({ mooreOk: false, oldestPendingAgeMs: 0 });
    expect(r1.created.length).toBe(1);
    expect(wd.snapshot().alerts.find((a) => a.kind === "troubleshooter")?.status).toBe("recommended");
    expect(wd.snapshot().watchdog.pollCount).toBe(1);

    // Repeated unhealthy poll must not spam duplicate alerts.
    now += 1000;
    wd.pollFailsafe({ mooreOk: false, oldestPendingAgeMs: 0 });
    expect(wd.snapshot().alerts.filter((a) => a.kind === "troubleshooter" && a.status === "recommended").length).toBe(1);

    // Queue stall exceeding threshold raises a debugger alert; healthy poll resolves auto alerts.
    now += 1000;
    wd.pollFailsafe({ mooreOk: true, oldestPendingAgeMs: 7000, queueDepth: 3 });
    const stalled = wd.snapshot().alerts.find((a) => a.kind === "debugger" && a.auto);
    expect(stalled?.status).toBe("recommended");
    expect(stalled?.reason.toLowerCase()).toContain("stalled");
    expect(wd.snapshot().alerts.find((a) => a.kind === "troubleshooter" && a.auto)?.status).toBe("resolved");

    // Repeated stalled polls with a larger age must update the same alert, not create new ones.
    now += 1000;
    const r2 = wd.pollFailsafe({ mooreOk: true, oldestPendingAgeMs: 9000, queueDepth: 4 });
    expect(r2.created.length).toBe(0);
    expect(wd.snapshot().alerts.filter((a) => a.kind === "debugger" && a.auto).length).toBe(1);

    now += 1000;
    wd.pollFailsafe({ mooreOk: true, oldestPendingAgeMs: 0, queueDepth: 0 });
    expect(wd.snapshot().alerts.find((a) => a.kind === "debugger" && a.auto)?.status).toBe("resolved");
    expect(wd.snapshot().alerts.find((a) => a.kind === "debugger" && a.auto)?.resolvedAt).toBeTruthy();
  });
});
