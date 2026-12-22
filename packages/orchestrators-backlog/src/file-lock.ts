import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_LOCK_STALE_MS = 10_000;
export const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
const LOCK_RETRY_BASE_MS = 2;
const LOCK_RETRY_MAX_MS = 50;
const LOCK_RETRY_CODES = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);

export interface FileLockOptions {
  readonly staleMs?: number;
  readonly timeoutMs?: number;
}

interface LockRecord {
  readonly pid: number;
  readonly token: string;
  readonly createdAt: string;
}

function sleepSync(ms: number): void {
  try {
    const buf = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(buf, 0, 0, ms);
  } catch {
    // ignore
  }
}

function retryDelayMs(attempt: number): number {
  const base = Math.min(LOCK_RETRY_MAX_MS, LOCK_RETRY_BASE_MS * 2 ** Math.min(attempt, 5));
  return Math.max(1, Math.round(base * (0.5 + Math.random() * 0.5)));
}

function removeStaleLockSync(lockPath: string, staleMs: number): boolean {
  try {
    const stat = fs.statSync(lockPath);
    if (Date.now() - stat.mtimeMs <= staleMs) {
      return false;
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  const quarantine = `${lockPath}.stale-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.renameSync(lockPath, quarantine);
  } catch {
    return false;
  }
  try {
    fs.unlinkSync(quarantine);
  } catch {
    // ignore
  }
  return true;
}

function tryCreateLockSync(lockPath: string, token: string): boolean {
  let fd: number | undefined;
  try {
    // O_CREAT | O_EXCL: only one cross-process contender can create the lock file.
    fd = fs.openSync(lockPath, "wx", 0o600);
    const record: LockRecord = {
      pid: process.pid,
      token,
      createdAt: new Date().toISOString(),
    };
    fs.writeSync(fd, JSON.stringify(record));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    return true;
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (!LOCK_RETRY_CODES.has(code)) {
      throw error;
    }
    return false;
  }
}

export function releaseFileLock(lockPath: string, token: string): void {
  try {
    const raw = fs.readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<LockRecord>;
    if (parsed.token !== token) {
      return;
    }
    fs.unlinkSync(lockPath);
  } catch {
    // ignore
  }
}

export async function acquireFileLock(lockPath: string, options: FileLockOptions = {}): Promise<string> {
  const staleMs = options.staleMs ?? DEFAULT_LOCK_STALE_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const startedAt = Date.now();
  const token = randomUUID();
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  let attempt = 0;
  while (true) {
    if (tryCreateLockSync(lockPath, token)) {
      return token;
    }
    const staleRemoved = removeStaleLockSync(lockPath, staleMs);
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out acquiring file lock: ${lockPath}`);
    }
    attempt++;
    await new Promise((resolve) => setTimeout(resolve, staleRemoved ? 1 : retryDelayMs(attempt)));
  }
}

export function acquireFileLockSync(lockPath: string, options: FileLockOptions = {}): string {
  const staleMs = options.staleMs ?? DEFAULT_LOCK_STALE_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const startedAt = Date.now();
  const token = randomUUID();
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  let attempt = 0;
  while (true) {
    if (tryCreateLockSync(lockPath, token)) {
      return token;
    }
    const staleRemoved = removeStaleLockSync(lockPath, staleMs);
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out acquiring file lock: ${lockPath}`);
    }
    attempt++;
    sleepSync(staleRemoved ? 1 : retryDelayMs(attempt));
  }
}

export async function withFileLock<T>(
  lockPath: string,
  fn: () => T | Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const token = await acquireFileLock(lockPath, options);
  try {
    return await fn();
  } finally {
    releaseFileLock(lockPath, token);
  }
}

export function withFileLockSync<T>(lockPath: string, fn: () => T, options: FileLockOptions = {}): T {
  const token = acquireFileLockSync(lockPath, options);
  try {
    return fn();
  } finally {
    releaseFileLock(lockPath, token);
  }
}
