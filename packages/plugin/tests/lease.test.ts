import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquireAutostartLease, AUTOSTART_LOCK_NAME } from "../opencode/lib/lease.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) {
    try {
      cleanup.pop()!();
    } catch {}
  }
});

describe("autostart lease", () => {
  test("first owner acquires, second is rejected, stale/dead leases can be stolen once", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-lease-"));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const t0 = 1_000_000;
    expect(acquireAutostartLease(dir, t0, process.pid, 15_000)).toBe(true);
    expect(acquireAutostartLease(dir, t0 + 100, process.pid, 15_000)).toBe(false);
    // Lease older than the window is stale and can be stolen.
    expect(acquireAutostartLease(dir, t0 + 20_000, process.pid, 15_000)).toBe(true);
    expect(acquireAutostartLease(dir, t0 + 20_100, process.pid, 15_000)).toBe(false);
    // Lease owned by a dead pid is stale even when fresh.
    const lockDir = path.join(dir, AUTOSTART_LOCK_NAME);
    fs.rmSync(lockDir, { recursive: true, force: true });
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, "lease.json"), JSON.stringify({ pid: 999999, at: t0 + 20_200 }), "utf8");
    expect(acquireAutostartLease(dir, t0 + 20_300, process.pid, 15_000)).toBe(true);
  });
});
