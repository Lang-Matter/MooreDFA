/**
 * Durable process identity tracking `(PID, StartTimeUtc, CommandLine)`.
 *
 * A bare PID can be recycled, so callers store all three fields and verify them before signalling a
 * process. Linux reads `/proc`; Windows queries `Win32_Process` through CIM/PowerShell.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface TrackedProcessIdentity {
  readonly pid: number;
  readonly startTimeUtc: string;
  readonly commandLine: string;
}

export interface ProcessIdentityReadOptions {
  /** Override the procfs root for hermetic Linux tests. */
  readonly procRoot?: string;
  /** Linux clock ticks per second (USER_HZ); defaults to 100. */
  readonly clockTicksPerSecond?: number;
}

export class ProcessTrackingError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ProcessTrackingError";
  }
}

function normalizeCommandLine(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function createProcessIdentity(pid: number, startTimeUtc: string, commandLine: string): TrackedProcessIdentity {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new ProcessTrackingError(`Invalid process id: ${String(pid)}`);
  }
  const parsedMs = Date.parse(startTimeUtc);
  if (!Number.isFinite(parsedMs)) {
    throw new ProcessTrackingError(`Invalid startTimeUtc timestamp: ${String(startTimeUtc)}`);
  }
  const normalizedCommandLine = normalizeCommandLine(commandLine);
  if (normalizedCommandLine.length === 0) {
    throw new ProcessTrackingError("CommandLine must be non-empty");
  }
  return {
    pid,
    startTimeUtc: new Date(parsedMs).toISOString(),
    commandLine: normalizedCommandLine,
  };
}

/** True only when PID, start time, and command line all identify the same process. */
export function matchesProcessIdentity(expected: TrackedProcessIdentity, actual: TrackedProcessIdentity): boolean {
  if (expected.pid !== actual.pid) return false;
  if (Date.parse(expected.startTimeUtc) !== Date.parse(actual.startTimeUtc)) return false;
  return normalizeCommandLine(expected.commandLine) === normalizeCommandLine(actual.commandLine);
}

function readLinuxProcessIdentity(pid: number, options: ProcessIdentityReadOptions): TrackedProcessIdentity | null {
  const procRoot = options.procRoot ?? "/proc";
  try {
    const statText = fs.readFileSync(path.join(procRoot, String(pid), "stat"), "utf8");
    const closeParen = statText.lastIndexOf(")");
    if (closeParen === -1) return null;
    const fields = statText.slice(closeParen + 2).trim().split(/\s+/);
    const startTicks = Number(fields[19]); // field 22 overall: starttime
    if (!Number.isFinite(startTicks)) return null;
    let bootSeconds = 0;
    const procStat = fs.readFileSync(path.join(procRoot, "stat"), "utf8");
    const btime = /^btime\s+(\d+)/m.exec(procStat);
    if (btime) bootSeconds = Number(btime[1]);
    const hz = options.clockTicksPerSecond ?? 100;
    const startMs = Math.round((bootSeconds + startTicks / hz) * 1000);
    const cmdRaw = fs.readFileSync(path.join(procRoot, String(pid), "cmdline"), "utf8");
    const commandLine = cmdRaw.split("\0").filter((part) => part.length > 0).join(" ");
    return createProcessIdentity(pid, new Date(startMs).toISOString(), commandLine);
  } catch {
    return null;
  }
}

function parseWindowsDateTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const msMatch = /^\/Date\((-?\d+)\)\/$/.exec(value);
  const ms = msMatch ? Number(msMatch[1]) : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function readWindowsProcessIdentity(pid: number): TrackedProcessIdentity | null {
  try {
    const script = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction SilentlyContinue | Select-Object -First 1; if ($p) { [pscustomobject]@{ ProcessId = $p.ProcessId; CreationDate = $p.CreationDate.ToUniversalTime().ToString('o'); CommandLine = $p.CommandLine } | ConvertTo-Json -Compress }`;
    const raw = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", timeout: 5000, windowsHide: true },
    ).trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { ProcessId?: unknown; CreationDate?: unknown; CommandLine?: unknown };
    const startTimeUtc = parseWindowsDateTime(parsed.CreationDate);
    const processId = Number(parsed.ProcessId);
    if (!startTimeUtc || !Number.isInteger(processId) || typeof parsed.CommandLine !== "string") return null;
    return createProcessIdentity(processId, startTimeUtc, parsed.CommandLine);
  } catch {
    return null;
  }
}

/** Read the live identity of a process, or null if it is not running / cannot be inspected. */
export function getProcessIdentity(pid: number, options: ProcessIdentityReadOptions = {}): TrackedProcessIdentity | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  // An explicit procRoot is a hermetic procfs fixture; honour it on any platform.
  if (options.procRoot !== undefined) return readLinuxProcessIdentity(pid, options);
  if (process.platform === "win32") return readWindowsProcessIdentity(pid);
  return readLinuxProcessIdentity(pid, options);
}

export function isProcessIdentityAlive(
  expected: TrackedProcessIdentity,
  options: ProcessIdentityReadOptions = {},
): boolean {
  const actual = getProcessIdentity(expected.pid, options);
  return actual !== null && matchesProcessIdentity(expected, actual);
}

export function writeProcessIdentityFile(filePath: string, identity: TrackedProcessIdentity): void {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, `${JSON.stringify(identity, null, 2)}\n`, "utf8");
}

export function readProcessIdentityFile(filePath: string): TrackedProcessIdentity | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8")) as Partial<TrackedProcessIdentity>;
    if (typeof parsed.pid !== "number" || typeof parsed.startTimeUtc !== "string" || typeof parsed.commandLine !== "string") {
      return null;
    }
    return createProcessIdentity(parsed.pid, parsed.startTimeUtc, parsed.commandLine);
  } catch {
    return null;
  }
}
