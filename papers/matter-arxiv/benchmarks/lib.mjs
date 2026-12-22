import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const BENCH_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PAPER_DIR = path.resolve(BENCH_DIR, "..");
export const REPO_ROOT = path.resolve(PAPER_DIR, "../..");
export const RESULTS_DIR = path.join(BENCH_DIR, "results");

function gitValue(args, fallback = "unknown") {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || fallback;
  } catch {
    return fallback;
  }
}

export function collectEnvironment() {
  const cpus = os.cpus();
  return {
    date: new Date().toISOString(),
    commitSha: gitValue(["rev-parse", "HEAD"]),
    branch: gitValue(["branch", "--show-current"]),
    bunVersion: typeof Bun !== "undefined" ? Bun.version : process.versions.bun ?? "unknown",
    platform: os.platform(),
    arch: os.arch(),
    osRelease: os.release(),
    osVersion: os.version(),
    cpuModel: cpus[0]?.model ?? "unknown",
    cpuCount: cpus.length,
    totalMemoryBytes: os.totalmem(),
    hostname: os.hostname(),
  };
}

function round(value, digits = 6) {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

// Linear-interpolation quantile (R type 7), matching common benchmark reporting.
export function quantile(sorted, q) {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function summarizeMs(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = n === 0 ? NaN : sorted.reduce((sum, value) => sum + value, 0) / n;
  const variance = n === 0 ? NaN : sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n;
  return {
    count: n,
    minMs: round(sorted[0]),
    medianMs: round(quantile(sorted, 0.5)),
    p95Ms: round(quantile(sorted, 0.95)),
    maxMs: round(sorted[n - 1]),
    meanMs: round(mean),
    stdevMs: round(Math.sqrt(variance)),
  };
}

export function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function resultPathFor(id) {
  return path.join(RESULTS_DIR, `${id.toLowerCase()}.json`);
}

export function writeResult(result) {
  const file = resultPathFor(result.id);
  writeJson(file, result);
  return file;
}

export async function finish(result) {
  const file = writeResult(result);
  console.log(`${result.id}: status=${result.status} ok=${result.ok} -> ${path.relative(REPO_ROOT, file)}`);
  if (!result.ok) process.exitCode = 1;
  return result;
}
