import fs from "node:fs";
import path from "node:path";

export interface LeaseInfo {
  pid: number;
  at: number;
}

export const DEFAULT_LEASE_MS = 15_000;
export const AUTOSTART_LOCK_NAME = "autostart.lock";

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === "EPERM";
  }
}

function readLease(lockDir: string): Partial<LeaseInfo> | null {
  try {
    const raw = fs.readFileSync(path.join(lockDir, "lease.json"), "utf8");
    const parsed = JSON.parse(raw) as Partial<LeaseInfo>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Single-owner autostart lease. `mkdir` is atomic on Windows/POSIX, so concurrent OpenCode
 * sessions cannot both create the lock. A stale lease (older than leaseMs or dead pid) is
 * stolen with an atomic rename before a single winner re-creates the lock (no TOCTOU rm race).
 */
export function acquireAutostartLease(
  dataDir: string,
  nowMs: number = Date.now(),
  pid: number = process.pid,
  leaseMs: number = DEFAULT_LEASE_MS,
): boolean {
  const lockDir = path.join(dataDir, AUTOSTART_LOCK_NAME);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch {
    return false;
  }
  const tryCreate = (): boolean => {
    try {
      fs.mkdirSync(lockDir);
    } catch {
      return false;
    }
    try {
      fs.writeFileSync(path.join(lockDir, "lease.json"), JSON.stringify({ pid, at: nowMs } satisfies LeaseInfo), "utf8");
      return true;
    } catch {
      try {
        fs.rmSync(lockDir, { recursive: true, force: true });
      } catch {}
      return false;
    }
  };
  if (tryCreate()) return true;

  const info = readLease(lockDir);
  const age = nowMs - Number(info?.at ?? 0);
  const stale = !info || !Number.isFinite(age) || age > leaseMs || !pidAlive(Number(info?.pid ?? 0));
  if (!stale) return false;
  // Atomic steal: only one contender can rename the stale lock directory away.
  const quarantine = `${lockDir}.stale-${pid}-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.renameSync(lockDir, quarantine);
  } catch {
    // Another contender already stole it (or it vanished); do not touch the new owner's lock.
    return false;
  }
  try {
    fs.rmSync(quarantine, { recursive: true, force: true });
  } catch {}
  return tryCreate();
}
