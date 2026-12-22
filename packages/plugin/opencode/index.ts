/**
 * OpenCode v2 plugin entry: "moore-automaton".
 *
 * OpenCode 2.x auto-discovers `<config>/plugins/<dir>/index.ts` and expects a default export
 * `{ id, setup(ctx) }`. This plugin is observation-only, dependency-free and fail-open:
 *  - hooks forward prompt / completed tool call / session idle events to a loopback sidecar
 *    (`http://127.0.0.1:4139`) using fire-and-forget fetch calls with an AbortSignal timeout;
 *  - the sidecar drives Moore Automaton reverse-drive and captures screenshots;
 *  - every error is swallowed so OpenCode sessions are never blocked or modified;
 *  - `MOORE_OPENCODE_DISABLED=1` disables all hooks;
 *  - if the sidecar is not reachable and `MOORE_SIDECAR_AUTOSTART` is not disabled, setup
 *    starts it detached once via Bun.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { extractSessionId, sanitizeSessionId } from "./lib/mapping.ts";
import { acquireAutostartLease } from "./lib/lease.ts";

const PLUGIN_ID = "moore-automaton";
const DEFAULT_SIDECAR_URL = "http://127.0.0.1:4139";

interface HookDomainLike {
  hook?: (name: string, callback: (event: any) => void | Promise<void>) => unknown;
}

interface OpenCodePluginContextLike {
  session?: HookDomainLike;
  tool?: HookDomainLike;
  location?: { directory?: string };
}

function envFlag(name: string): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return false;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

export function isDisabled(): boolean {
  return envFlag("MOORE_OPENCODE_DISABLED");
}

function sidecarUrl(): string {
  return (process.env.MOORE_SIDECAR_URL?.trim() || DEFAULT_SIDECAR_URL).replace(/\/+$/, "");
}

function pluginDir(): string {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return process.cwd();
  }
}

function autostartEnabled(): boolean {
  const raw = process.env.MOORE_SIDECAR_AUTOSTART;
  if (raw === undefined || raw === "") return true;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

function wingetBunCandidates(): string[] {
  const localAppData = process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), "AppData", "Local");
  const packagesDir = path.join(localAppData, "Microsoft", "WinGet", "Packages");
  try {
    return fs
      .readdirSync(packagesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^Oven-sh\.Bun/i.test(entry.name))
      .map((entry) => path.join(packagesDir, entry.name, "bun-windows-x64", "bun.exe"));
  } catch {
    return [];
  }
}

export function resolveBunBin(): string {
  const explicit = process.env.MOORE_BUN_BIN?.trim();
  if (explicit) return explicit;
  if (process.versions.bun && process.execPath && !/opencode/i.test(path.basename(process.execPath))) return process.execPath;
  const candidates = [
    path.join(os.homedir(), ".bun", "bin", "bun.exe"),
    path.join(os.homedir(), ".local", "bin", "bun.exe"),
    ...wingetBunCandidates(),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {}
  }
  return "bun";
}

let autostartAttempted = false;

async function ensureSidecar(): Promise<void> {
  if (autostartAttempted || !autostartEnabled()) return;
  autostartAttempted = true;
  const targetUrl = sidecarUrl();
  try {
    const health = await fetch(`${targetUrl}/health`, { signal: AbortSignal.timeout(350) });
    if (health.ok) return;
  } catch {
    // not running; try detached start
  }
  try {
    const entry = path.join(pluginDir(), "main.ts");
    if (!fs.existsSync(entry)) return;
    const bunBin = resolveBunBin();
    const dataDir = process.env.MOORE_DATA_DIR?.trim() || path.join(os.homedir(), ".local", "share", "opencode", "moore-automaton");
    fs.mkdirSync(dataDir, { recursive: true });
    // Single-owner lease: concurrent OpenCode sessions must not spawn duplicate sidecars.
    if (!acquireAutostartLease(dataDir)) return;
    const env: Record<string, string | undefined> = { ...process.env, MOORE_OPENCODE_SIDECAR_CHILD: "1" };
    try {
      const parsed = new URL(targetUrl);
      env.MOORE_SIDECAR_HOST = env.MOORE_SIDECAR_HOST || parsed.hostname;
      env.MOORE_SIDECAR_PORT = env.MOORE_SIDECAR_PORT || parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    } catch {}
    const child = spawn(bunBin, [entry], {
      cwd: pluginDir(),
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // fail-open: never disturb OpenCode
  }
}

function fireAndForgetForward(event: Record<string, unknown>): void {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 800);
    void fetch(`${sidecarUrl()}/api/opencode/event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...event, timestamp: new Date().toISOString() }),
      signal: controller.signal,
    })
      .catch(() => {})
      .finally(() => clearTimeout(timeout));
  } catch {
    // fail-open
  }
}

function sessionIdOf(event: any): string | null {
  const id = extractSessionId(event);
  return id ? sanitizeSessionId(id) : null;
}

function summarizeInput(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object") return {};
  const obj = input as Record<string, unknown>;
  const allowed = ["path", "filePath", "pattern", "query", "description", "agent", "command", "url"];
  const out: Record<string, unknown> = {};
  for (const key of allowed) {
    if (typeof obj[key] === "string") out[key] = (obj[key] as string).slice(0, 200);
  }
  return out;
}

export default {
  id: PLUGIN_ID,
  async setup(ctx: OpenCodePluginContextLike): Promise<void> {
    if (isDisabled()) return;
    const directory = ctx?.location?.directory ?? process.cwd();
    // Fire-and-forget: never delay OpenCode plugin setup on sidecar startup.
    void ensureSidecar().catch(() => {});

    const send = (payload: Record<string, unknown>) => fireAndForgetForward(payload);

    try {
      await ctx?.session?.hook?.("prompt", async (event: any) => {
        try {
          const sessionID = sessionIdOf(event);
          if (!sessionID) return;
          const prompt = event?.prompt as { text?: unknown } | undefined;
          send({
            type: "prompt",
            sessionID,
            directory,
            text: typeof prompt?.text === "string" ? prompt.text.slice(0, 16_384) : "",
            payload: {},
          });
        } catch {}
      });
    } catch {}

    try {
      await ctx?.tool?.hook?.("execute.after", async (event: any) => {
        try {
          if (event?.status && event.status !== "completed") return;
          const sessionID = sessionIdOf(event);
          if (!sessionID) return;
          send({
            type: "tool.execute.after",
            sessionID,
            directory,
            tool: typeof event?.tool === "string" ? event.tool : "unknown",
            payload: { tool: typeof event?.tool === "string" ? event.tool : "unknown", input: summarizeInput(event?.input) },
          });
        } catch {}
      });
    } catch {}

    try {
      await ctx?.session?.hook?.("experimental.idle", async (event: any) => {
        try {
          const sessionID = sessionIdOf(event);
          if (!sessionID) return;
          send({ type: "session.idle", sessionID, directory, payload: {} });
        } catch {}
      });
    } catch {}
  },
};
