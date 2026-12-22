import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DEFAULT_QUAL_ID, WORKFLOW_QUAL_IDS } from "../../../core-model/src/index.ts";

export const EVAL_BASE_URL_RE = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/;
const EVAL_OUTPUT_MAX_CHARS = 20_000;
const DEFAULT_EVAL_TIMEOUT_MS = 120_000;
const MOORE_REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..");

export class EvalRunnerValidationError extends Error {
  readonly code = "EVAL_INPUT_INVALID";
}

export class EvalRunnerBusyError extends Error {
  readonly code = "EVAL_RUN_BUSY";
}

export interface EvalRunRequest {
  sessionId?: string;
  dir: string;
  qual?: string;
  baseUrl?: string;
  automatonId?: string | null;
  mooreDir?: string;
  evalsRepo?: string;
  timeoutMs?: number;
}

export interface EvalRunResult {
  ok: boolean;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  dir: string;
  qual: string;
  baseUrl: string | null;
  scorecard: unknown | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  spawnError: string | null;
}

export interface EvalUsageSummary {
  qualId: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  durationMs: number;
  qualityScore: number | null;
  status: string;
}

function isPathInside(parent: string, candidate: string): boolean {
  const rel = relative(parent, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function hasTraversalSegment(rawPath: string): boolean {
  return rawPath.split(/[\\/]+/).some((segment) => segment === "..");
}

export function resolveEvalsRepo(rawRepo?: string): string {
  const raw = (rawRepo ?? process.env.MOORE_EVALS_REPO ?? "").trim();
  if (!raw) {
    throw new EvalRunnerValidationError("MOORE_EVALS_REPO is not configured");
  }
  const configured = resolve(raw);
  if (!existsSync(configured)) {
    throw new EvalRunnerValidationError(`MOORE_EVALS_REPO does not exist: ${configured}`);
  }
  let realRepo: string;
  try {
    realRepo = realpathSync(configured);
  } catch {
    throw new EvalRunnerValidationError(`MOORE_EVALS_REPO cannot be resolved: ${configured}`);
  }
  if (!statSync(realRepo).isDirectory()) {
    throw new EvalRunnerValidationError(`MOORE_EVALS_REPO is not a directory: ${configured}`);
  }
  const runnerPath = join(realRepo, "runner", "run-evals.mjs");
  if (!existsSync(runnerPath)) {
    throw new EvalRunnerValidationError(`eval runner not found: ${runnerPath}`);
  }
  return realRepo;
}

export function resolveContainedEvalDir(evalsRepo: string, requestedDir: string): string {
  if (typeof requestedDir !== "string" || !requestedDir.trim()) {
    throw new EvalRunnerValidationError("dir is required");
  }
  if (requestedDir.includes("\0") || hasTraversalSegment(requestedDir)) {
    throw new EvalRunnerValidationError("dir must not contain path traversal segments");
  }
  const realRepo = realpathSync(evalsRepo);
  const candidate = resolve(realRepo, requestedDir);
  let realDir: string;
  try {
    realDir = realpathSync(candidate);
  } catch {
    throw new EvalRunnerValidationError(`dir does not exist inside evalsRepo: ${requestedDir}`);
  }
  if (!isPathInside(realRepo, realDir)) {
    throw new EvalRunnerValidationError("dir must stay inside evalsRepo");
  }
  if (!statSync(realDir).isDirectory()) {
    throw new EvalRunnerValidationError("dir must be a directory");
  }
  return realDir;
}

export function validateEvalQual(rawQual?: string | null): string {
  const qual =
    rawQual === undefined || rawQual === null || rawQual === ""
      ? DEFAULT_QUAL_ID
      : String(rawQual).trim().toLowerCase();
  if (!(WORKFLOW_QUAL_IDS as readonly string[]).includes(qual)) {
    throw new EvalRunnerValidationError(
      `unknown qual "${rawQual}"; expected one of: ${WORKFLOW_QUAL_IDS.join(", ")}`,
    );
  }
  return qual;
}

export function validateEvalBaseUrl(rawBaseUrl: string): string {
  if (typeof rawBaseUrl !== "string" || !EVAL_BASE_URL_RE.test(rawBaseUrl)) {
    throw new EvalRunnerValidationError(
      "baseUrl must be a loopback http URL like http://127.0.0.1:<port>",
    );
  }
  const port = Number(rawBaseUrl.slice(rawBaseUrl.lastIndexOf(":") + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new EvalRunnerValidationError("baseUrl port must be between 1 and 65535");
  }
  return rawBaseUrl;
}

export function resolveMooreRepoRoot(start = MOORE_REPO_ROOT): string {
  const candidates = [
    start,
    resolve(start, "..", ".."),
    resolve(start, "..", "..", ".."),
    MOORE_REPO_ROOT,
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "packages", "debugger", "debugger-service", "server.ts"))) {
      return candidate;
    }
  }
  return MOORE_REPO_ROOT;
}

function resolveBunCommand(): string {
  const base = basename(process.execPath).toLowerCase();
  if (base === "bun" || base === "bun.exe") return process.execPath;
  return process.platform === "win32" ? "bun.exe" : "bun";
}

function terminateChild(child: ChildProcess, detached: boolean): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => {
      try {
        child.kill();
      } catch {}
    });
    return;
  }
  try {
    if (detached) process.kill(-pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
}

function clampTimeout(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return DEFAULT_EVAL_TIMEOUT_MS;
  return Math.max(1, Math.min(600_000, Math.floor(raw)));
}

export function extractEvalUsage(
  scorecard: any,
  options: { qual: string; fallbackDurationMs: number; exitCode: number | null; timedOut: boolean },
): EvalUsageSummary {
  const qualReport = scorecard?.qual ?? {};
  const metrics = qualReport.metrics ?? {};
  const tokens = metrics.tokens ?? {};
  const selectedQual = typeof qualReport.selected === "string" ? qualReport.selected : options.qual;
  const scores = qualReport.scores ?? {};
  const qualScore = typeof scores[selectedQual] === "number" ? scores[selectedQual] : null;
  const summaryScore = typeof scorecard?.summary?.score === "number" ? scorecard.summary.score : null;
  const qualityScore = qualScore ?? summaryScore;
  const numberOrZero = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  return {
    qualId: selectedQual,
    tokensIn: numberOrZero(tokens.input),
    tokensOut: numberOrZero(tokens.output),
    costUsd: numberOrZero(metrics.costUsd),
    durationMs: Math.round(numberOrZero(metrics.wallMs) || options.fallbackDurationMs),
    qualityScore,
    status: options.timedOut ? "timeout" : options.exitCode === 0 ? "passed" : "failed",
  };
}

export class EvalRunnerBridge {
  private running = false;
  private activeChild: ChildProcess | null = null;
  private activeDetached = false;

  get isRunning(): boolean {
    return this.running;
  }

  async run(request: EvalRunRequest): Promise<EvalRunResult> {
    if (!request || typeof request !== "object") {
      throw new EvalRunnerValidationError("eval run request must be an object");
    }
    const evalsRepo = resolveEvalsRepo(request.evalsRepo);
    const dir = resolveContainedEvalDir(evalsRepo, request.dir);
    const qual = validateEvalQual(request.qual);
    const baseUrl =
      request.baseUrl === undefined || request.baseUrl === null
        ? null
        : validateEvalBaseUrl(request.baseUrl);
    const mooreDir = resolveMooreRepoRoot(request.mooreDir || MOORE_REPO_ROOT);
    const timeoutMs = clampTimeout(request.timeoutMs);

    if (this.running) {
      throw new EvalRunnerBusyError("an eval run is already in progress");
    }
    this.running = true;

    const startedAt = Date.now();
    const outDir = mkdtempSync(join(tmpdir(), "moore-eval-run-"));
    const outPath = join(outDir, "scorecard.json");
    const runnerPath = join(evalsRepo, "runner", "run-evals.mjs");
    const args = [
      runnerPath,
      "--dir",
      dir,
      "--qual",
      qual,
      "--moore-dir",
      mooreDir,
      "--out",
      outPath,
    ];
    const detached = process.platform !== "win32";
    let stdout = "";
    let stderr = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let exitCode: number | null = null;
    let exitSignal: string | null = null;
    let timedOut = false;
    let spawnError: string | null = null;

    try {
      const child = spawn(resolveBunCommand(), args, {
        cwd: evalsRepo,
        env: {
          ...process.env,
          NO_COLOR: "1",
          ...(baseUrl ? { MOORE_DEBUG_BASE_URL: baseUrl } : {}),
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached,
        shell: false,
      });
      this.activeChild = child;
      this.activeDetached = detached;
      child.stdout?.on("data", (chunk: Buffer | string) => {
        const text = chunk.toString();
        const remaining = EVAL_OUTPUT_MAX_CHARS - stdout.length;
        if (text.length > remaining) stdoutTruncated = true;
        if (remaining > 0) stdout += text.slice(0, remaining);
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        const text = chunk.toString();
        const remaining = EVAL_OUTPUT_MAX_CHARS - stderr.length;
        if (text.length > remaining) stderrTruncated = true;
        if (remaining > 0) stderr += text.slice(0, remaining);
      });

      await new Promise<void>((resolvePromise) => {
        let settled = false;
        let killFallback: ReturnType<typeof setTimeout> | null = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (timeoutHandle) clearTimeout(timeoutHandle);
          if (killFallback) clearTimeout(killFallback);
          resolvePromise();
        };
        const timeoutHandle = setTimeout(() => {
          timedOut = true;
          terminateChild(child, detached);
          killFallback = setTimeout(finish, 2_000);
        }, timeoutMs);
        child.once("error", (error) => {
          spawnError = error instanceof Error ? error.message : String(error);
          finish();
        });
        child.once("close", (code, signal) => {
          exitCode = code;
          exitSignal = signal;
          finish();
        });
      });

      let scorecard: unknown | null = null;
      if (existsSync(outPath)) {
        try {
          scorecard = JSON.parse(readFileSync(outPath, "utf8"));
        } catch {
          scorecard = null;
        }
      }
      if (scorecard === null) {
        const trimmed = stdout.trim();
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
          try {
            scorecard = JSON.parse(trimmed);
          } catch {
            scorecard = null;
          }
        }
      }

      return {
        ok: !timedOut && spawnError === null,
        exitCode,
        signal: exitSignal,
        timedOut,
        durationMs: Date.now() - startedAt,
        dir,
        qual,
        baseUrl,
        scorecard,
        stdout,
        stderr,
        stdoutTruncated,
        stderrTruncated,
        spawnError,
      };
    } finally {
      this.activeChild = null;
      this.activeDetached = false;
      this.running = false;
      try {
        rmSync(dirname(outPath), { recursive: true, force: true });
      } catch {}
    }
  }

  dispose(): void {
    if (this.activeChild) {
      terminateChild(this.activeChild, this.activeDetached);
      this.activeChild = null;
    }
    this.running = false;
  }
}
