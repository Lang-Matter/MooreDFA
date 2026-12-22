import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { redactSecrets } from "./redact.ts";

export interface MooreSummary {
  ok: boolean;
  error?: string | null;
  skipped?: boolean;
  verb?: string;
  event?: string | null;
  automatonId?: string | null;
  automatonName?: string | null;
  state?: string | null;
  stepCount?: number | null;
  compileOk?: boolean;
}

export interface ScreenshotRecord {
  id: string;
  sequence: number;
  eventId: string;
  capturedAt: string;
  eventType: string;
  tool: string | null;
  reason: string | null;
  file: string | null;
  localFile?: string | null;
  sha256: string;
  bytes: number;
  targetUrl: string;
  method: string;
  extraFiles: string[];
  moore: MooreSummary;
  repo?: {
    name: string;
    branch: string;
    commit?: string | null;
    pushed?: boolean;
    error?: string | null;
  };
}

export interface SessionState {
  schemaVersion: 1;
  sessionID: string;
  automatonId: string | null;
  automatonName: string;
  state: string | null;
  stepCount: number;
  sequence: number;
  createdAt: string;
  updatedAt: string;
  captures: ScreenshotRecord[];
}

const LOCK_STALE_MS = 10_000;
const LOCK_TIMEOUT_MS = 10_000;
const LOCK_RETRY_BASE_MS = 2;
const LOCK_RETRY_MAX_MS = 50;
const LOCK_RETRY_CODES = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);
const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_RETRY_DELAYS_MS = [15, 30, 60, 90];

interface LockRecord {
  readonly pid: number;
  readonly token: string;
  readonly createdAt: string;
}

function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // ignore
  }
}

function retryDelayMs(attempt: number): number {
  const base = Math.min(LOCK_RETRY_MAX_MS, LOCK_RETRY_BASE_MS * 2 ** Math.min(attempt, 5));
  return Math.max(1, Math.round(base * (0.5 + Math.random() * 0.5)));
}

function tryCreateLock(lockPath: string, token: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(lockPath, "wx", 0o600);
    const record: LockRecord = { pid: process.pid, token, createdAt: new Date().toISOString() };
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

function removeStaleLock(lockPath: string): boolean {
  try {
    const stat = fs.statSync(lockPath);
    if (Date.now() - stat.mtimeMs <= LOCK_STALE_MS) {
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

function releaseLock(lockPath: string, token: string): void {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as Partial<LockRecord>;
    if (parsed.token !== token) return;
    fs.unlinkSync(lockPath);
  } catch {
    // ignore
  }
}

function withLockSync<T>(lockPath: string, fn: () => T): T {
  const startedAt = Date.now();
  const token = crypto.randomBytes(8).toString("hex");
  let attempt = 0;
  while (true) {
    if (tryCreateLock(lockPath, token)) {
      try {
        return fn();
      } finally {
        releaseLock(lockPath, token);
      }
    }
    const staleRemoved = removeStaleLock(lockPath);
    if (Date.now() - startedAt > LOCK_TIMEOUT_MS) {
      throw new Error(`Timed out acquiring file lock: ${lockPath}`);
    }
    attempt++;
    sleepSync(staleRemoved ? 1 : retryDelayMs(attempt));
  }
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function atomicWriteJson(filePath: string, value: unknown): void {
  ensureDir(path.dirname(filePath));
  withLockSync(`${filePath}.lock`, () => {
    const nonce = crypto.randomBytes(6).toString("hex");
    const tmp = `${filePath}.${process.pid}.${Date.now()}.${nonce}.tmp`;
    const payload = Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
    let fd: number | undefined;
    try {
      fd = fs.openSync(tmp, "wx", 0o600);
      let written = 0;
      while (written < payload.length) {
        written += fs.writeSync(fd, payload, written, payload.length - written);
      }
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      let lastErr: unknown;
      for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt++) {
        try {
          fs.renameSync(tmp, filePath);
          lastErr = undefined;
          return;
        } catch (err: any) {
          lastErr = err;
          const code = err?.code;
          if (!RENAME_RETRY_CODES.has(code) || attempt === RENAME_RETRY_DELAYS_MS.length) {
            break;
          }
          sleepSync(RENAME_RETRY_DELAYS_MS[attempt]!);
        }
      }
      throw lastErr;
    } catch (err) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
      throw err;
    }
  });
}

export function sessionStatePath(dataDir: string, sessionID: string): string {
  return path.join(dataDir, "sessions", `${sessionID}.json`);
}

export function readSessionState(dataDir: string, sessionID: string, automatonName: string): SessionState | null {
  const file = sessionStatePath(dataDir, sessionID);
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as SessionState;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.captures)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function newSessionState(sessionID: string, automatonName: string, nowIso: string): SessionState {
  return {
    schemaVersion: 1,
    sessionID,
    automatonId: null,
    automatonName,
    state: null,
    stepCount: 0,
    sequence: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    captures: [],
  };
}

export function writeSessionState(dataDir: string, state: SessionState): void {
  atomicWriteJson(sessionStatePath(dataDir, state.sessionID), state);
}

export function appendEventLog(dataDir: string, record: Record<string, unknown>): void {
  try {
    ensureDir(dataDir);
    fs.appendFileSync(path.join(dataDir, "events.ndjson"), redactSecrets(JSON.stringify(record)) + "\n", "utf8");
  } catch {
    // fail-open logging
  }
}

export function listSessionStates(dataDir: string): SessionState[] {
  const dir = path.join(dataDir, "sessions");
  const out: SessionState[] = [];
  try {
    if (!fs.existsSync(dir)) return out;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as SessionState;
        if (parsed && typeof parsed.sessionID === "string") out.push(parsed);
      } catch {}
    }
  } catch {}
  return out;
}

export function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256");
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest("hex");
}
