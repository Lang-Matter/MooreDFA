import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createProcessIdentity,
  getProcessIdentity,
  matchesProcessIdentity,
  ProcessTrackingError,
  readProcessIdentityFile,
  writeProcessIdentityFile,
} from "../src/process-tracking.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "installer-process-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("installer-core process identity tracking", () => {
  test("compares PID, StartTimeUtc, and CommandLine exactly", () => {
    const expected = createProcessIdentity(4242, "2026-01-02T03:04:05.000Z", "bun  run  server.ts");
    expect(expected.commandLine).toBe("bun run server.ts");
    expect(matchesProcessIdentity(expected, { ...expected, commandLine: "bun run server.ts" })).toBe(true);
    expect(matchesProcessIdentity(expected, { ...expected, pid: 4243 })).toBe(false);
    expect(matchesProcessIdentity(expected, { ...expected, startTimeUtc: "2026-01-02T03:04:06.000Z" })).toBe(false);
    expect(matchesProcessIdentity(expected, { ...expected, commandLine: "node server.ts" })).toBe(false);
    expect(() => createProcessIdentity(0, "2026-01-02T03:04:05.000Z", "bun")).toThrow(ProcessTrackingError);
    expect(() => createProcessIdentity(1, "not-a-date", "bun")).toThrow(ProcessTrackingError);
    expect(() => createProcessIdentity(1, "2026-01-02T03:04:05.000Z", "   ")).toThrow(ProcessTrackingError);
  });

  test("reads Linux procfs identity from StartTime ticks and cmdline", () => {
    const procRoot = makeTempDir();
    fs.mkdirSync(path.join(procRoot, "4242"), { recursive: true });
    fs.writeFileSync(path.join(procRoot, "stat"), "cpu 0 0 0\nbtime 1700000000\n");
    const rest = ["S", ...Array(18).fill("0"), "250", "0", "-1"];
    fs.writeFileSync(path.join(procRoot, "4242", "stat"), `4242 (bun worker) ${rest.join(" ")}\n`);
    fs.writeFileSync(path.join(procRoot, "4242", "cmdline"), "bun\0run\0server.ts\0");

    const identity = getProcessIdentity(4242, { procRoot, clockTicksPerSecond: 100 });
    expect(identity).not.toBeNull();
    expect(identity!.pid).toBe(4242);
    expect(identity!.startTimeUtc).toBe(new Date((1700000000 + 2.5) * 1000).toISOString());
    expect(identity!.commandLine).toBe("bun run server.ts");
    expect(getProcessIdentity(9999, { procRoot })).toBeNull();
  });

  test("persists and reloads tracked identities from JSON files", () => {
    const dir = makeTempDir();
    const file = path.join(dir, "services", "debugger.json");
    const identity = createProcessIdentity(77, "2026-05-06T07:08:09.000Z", "bun run server.ts");
    writeProcessIdentityFile(file, identity);
    expect(readProcessIdentityFile(file)).toEqual(identity);
    expect(readProcessIdentityFile(path.join(dir, "missing.json"))).toBeNull();
  });
});
