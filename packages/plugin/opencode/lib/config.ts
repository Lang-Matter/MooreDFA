import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type CaptureMode = "moore" | "desktop" | "both";
export type PublishMode = "push" | "local";

export interface BridgeConfig {
  dataDir: string;
  sidecarHost: string;
  sidecarPort: number;
  sidecarUrl: string;
  mooreBaseUrl: string;
  mooreScreenshotUrl: string;
  screenshotRepo: string;
  screenshotBranch: string;
  publishMode: PublishMode;
  captureMode: CaptureMode;
  sidecarAutostart: boolean;
  disabled: boolean;
  commandTimeoutMs: number;
  mooreTimeoutMs: number;
  chromePath: string;
  watchdogPollMs: number;
  watchdogStallMs: number;
  screenshotsDisabled: boolean;
}

export const DEFAULT_SIDECAR_PORT = 4139;
export const DEFAULT_MOORE_BASE_URL = "http://127.0.0.1:4129";
export const DEFAULT_SCREENSHOT_REPO = "";

function readPluginVersion(): string {
  const candidates = [
    new URL("../../package.json", import.meta.url), // repo checkout: packages/plugin/package.json
    new URL("../install.json", import.meta.url), // installed plugin: plugins/moore-automaton/install.json
  ];
  for (const url of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(url, "utf8")) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.trim().length > 0) return parsed.version.trim();
    } catch {}
  }
  return "unknown";
}

export const VERSION = readPluginVersion();

function asBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function asPort(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : fallback;
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.MOORE_DATA_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  return path.join(os.homedir(), ".local", "share", "opencode", "moore-automaton");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const dataDir = resolveDataDir(env);
  const sidecarHost = env.MOORE_SIDECAR_HOST?.trim() || "127.0.0.1";
  const sidecarPort = asPort(env.MOORE_SIDECAR_PORT, DEFAULT_SIDECAR_PORT);
  const sidecarUrl =
    env.MOORE_SIDECAR_URL?.trim().replace(/\/+$/, "") ||
    `http://${sidecarHost}:${sidecarPort}`;
  const mooreBaseUrl = (env.MOORE_BASE_URL?.trim() || DEFAULT_MOORE_BASE_URL).replace(/\/+$/, "");
  const mooreScreenshotUrl = env.MOORE_SCREENSHOT_URL?.trim() || `${mooreBaseUrl}/`;
  const rawMode = (env.MOORE_CAPTURE_MODE?.trim() || "moore").toLowerCase();
  const captureMode: CaptureMode = rawMode === "desktop" || rawMode === "both" ? rawMode : "moore";
  const rawPublish = (env.MOORE_PUBLISH?.trim() || "local").toLowerCase();
  const publishMode: PublishMode = rawPublish === "push" ? "push" : "local";
  return {
    dataDir,
    sidecarHost,
    sidecarPort,
    sidecarUrl,
    mooreBaseUrl,
    mooreScreenshotUrl,
    screenshotRepo: env.MOORE_SCREENSHOT_REPO?.trim() || DEFAULT_SCREENSHOT_REPO,
    screenshotBranch: env.MOORE_SCREENSHOT_BRANCH?.trim() || "main",
    publishMode,
    captureMode,
    sidecarAutostart: asBool(env.MOORE_SIDECAR_AUTOSTART, true),
    disabled: asBool(env.MOORE_OPENCODE_DISABLED, false),
    commandTimeoutMs: Number(env.MOORE_COMMAND_TIMEOUT_MS) > 0 ? Number(env.MOORE_COMMAND_TIMEOUT_MS) : 20000,
    mooreTimeoutMs: Number(env.MOORE_HTTP_TIMEOUT_MS) > 0 ? Number(env.MOORE_HTTP_TIMEOUT_MS) : 8000,
    chromePath: env.MOORE_CHROME_PATH?.trim() || "",
    watchdogPollMs: (() => {
      const raw = env.MOORE_WATCHDOG_POLL_MS;
      if (raw === undefined || raw.trim() === "") return 30_000;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) return 30_000;
      return parsed === 0 ? 0 : parsed;
    })(),
    watchdogStallMs: Number(env.MOORE_WATCHDOG_STALL_MS) > 0 ? Number(env.MOORE_WATCHDOG_STALL_MS) : 60_000,
    screenshotsDisabled: asBool(env.MOORE_SCREENSHOTS_DISABLED, true),
  };
}
