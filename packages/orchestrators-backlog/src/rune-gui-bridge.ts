/**
 * Bridge between the loopback panel server (`gobp` MCP server) and the OpenCode Desktop (Rune)
 * GUI plugin under `gui/`.
 *
 * The Rune plugin reads `gui-bridge.json` from its own plugin data dir
 * (`<rune data>/plugin-data/<plugin id>`) with `App.ReadDataFileAsync` and uses its bearer token
 * to call `POST <url>/api/tool`. The panel server writes that file whenever it starts (fresh or
 * reused) and the installer seeds it from `panel.json` before OpenCode has been restarted.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withFileLockSync } from "./file-lock.ts";

export const PANEL_SERVICE_NAME = "orchestrator-backlog-panel";
export const PANEL_DISCOVERY_FILENAME = "panel.json";
export const GUI_PLUGIN_ID = "orchestrator-backlog";
export const GUI_BRIDGE_FILENAME = "gui-bridge.json";
export const GUI_BRIDGE_SCHEMA_VERSION = 1;
export const GUI_BRIDGE_DIR_ENV = "GOBP_RUNE_PLUGIN_DATA_DIR";
export const RUNE_DATA_DIR_ENV = "GOBP_RUNE_DATA_DIR";

export interface GuiBridgeRecord {
  readonly schemaVersion: number;
  readonly service: string;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly bootstrapUrl: string;
  readonly token: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface RuneEnvOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly home?: string;
  readonly existsSync?: (target: string) => boolean;
  readonly readdirSync?: (dir: string) => readonly string[];
}

const RUNE_CHANNEL_PREFIX = "rune-opencode";
const RUNE_CHANNEL_DIRS = [
  "rune-opencode.stable",
  "rune-opencode",
  "rune-opencode.beta",
  "rune-opencode.debug",
] as const;

function runeBaseRoot(options: RuneEnvOptions): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || path.join(home, "AppData", "Roaming");
    return appData;
  }
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support");
  }
  return env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share");
}

/** Known Rune channels first (priority order), then any other `rune-opencode*` dirs in the base root. */
function runeChannelNames(options: RuneEnvOptions): string[] {
  const names: string[] = [...RUNE_CHANNEL_DIRS];
  const seen = new Set<string>(names);
  const readdir = options.readdirSync ?? ((dir: string) => fs.readdirSync(dir));
  try {
    for (const entry of [...readdir(runeBaseRoot(options))].sort()) {
      if (!entry.startsWith(RUNE_CHANNEL_PREFIX) || seen.has(entry)) continue;
      seen.add(entry);
      names.push(entry);
    }
  } catch {
    // Base dir missing or unreadable; fall back to the known release channels.
  }
  return names;
}

function runeBaseDirs(options: RuneEnvOptions): string[] {
  const root = runeBaseRoot(options);
  return runeChannelNames(options).map((name) => path.join(root, name));
}

/** Rune data dir candidates (one per release channel), highest priority first. */
export function listRuneDataDirCandidates(options: RuneEnvOptions = {}): string[] {
  return runeBaseDirs(options);
}

/**
 * Rune data dir used for installing the GUI plugin: explicit `GOBP_RUNE_DATA_DIR` / `--rune-data-dir`
 * first, otherwise the first existing channel data dir, or `undefined` when the desktop app is absent.
 */
export function resolveRuneDataDir(options: RuneEnvOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const exists = options.existsSync ?? ((target: string) => fs.existsSync(target));
  const explicit = env[RUNE_DATA_DIR_ENV]?.trim();
  if (explicit) return path.resolve(explicit);
  for (const root of runeBaseDirs(options)) {
    if (exists(root)) return root;
  }
  return undefined;
}

/**
 * Plugin-data dirs that receive `gui-bridge.json`: explicit `GOBP_RUNE_PLUGIN_DATA_DIR` (path-delimiter
 * separated, no auto-detect) or every Rune channel where this plugin is installed (plugin folder or
 * plugin-data folder exists).
 */
export function resolveGuiBridgeDirs(options: RuneEnvOptions = {}): string[] {
  const env = options.env ?? process.env;
  const exists = options.existsSync ?? ((target: string) => fs.existsSync(target));
  const dirs: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string): void => {
    const key = path.resolve(dir);
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(key);
  };
  const explicit = env[GUI_BRIDGE_DIR_ENV]?.trim();
  if (explicit) {
    for (const part of explicit.split(path.delimiter)) {
      const trimmed = part.trim();
      if (trimmed) add(trimmed);
    }
    return dirs;
  }
  for (const root of runeBaseDirs(options)) {
    const pluginDataDir = path.join(root, "plugin-data", GUI_PLUGIN_ID);
    const installedPluginDir = path.join(root, "plugins", GUI_PLUGIN_ID);
    if (exists(path.join(installedPluginDir, "plugin.toml")) || exists(installedPluginDir) || exists(pluginDataDir)) {
      add(pluginDataDir);
    }
  }
  return dirs;
}

const RENAME_MAX_ATTEMPTS = 3;
const RENAME_RETRY_DELAY_MS = 50;
const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const GUI_BRIDGE_LOCK_FILENAME = ".gui-bridge.json.lock";

function sleepSync(ms: number): void {
  try {
    const buf = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(buf, 0, 0, ms);
  } catch {
    // Atomics.wait is unavailable in this runtime; skip the backoff delay.
  }
}

/**
 * Writes `gui-bridge.json` atomically into one plugin-data dir. Returns the file path or null.
 * Renames are retried before giving up (Windows sharing violations); on final failure the temp file
 * is removed and the previous target is kept untouched so readers never observe partial JSON.
 */
export function writeGuiBridgeFile(pluginDataDir: string, record: GuiBridgeRecord): string | null {
  let tmp: string | null = null;
  try {
    fs.mkdirSync(pluginDataDir, { recursive: true });
    const lockPath = path.join(pluginDataDir, GUI_BRIDGE_LOCK_FILENAME);
    return withFileLockSync(lockPath, () => {
      const target = path.join(pluginDataDir, GUI_BRIDGE_FILENAME);
      const payload = `${JSON.stringify(record, null, 2)}\n`;
      const tmpPath = path.join(
        pluginDataDir,
        `.tmp-gui-bridge-${process.pid}-${crypto.randomBytes(6).toString("hex")}.json`,
      );
      tmp = tmpPath;
      let fd: number | undefined;
      try {
        fd = fs.openSync(tmpPath, "wx", 0o600);
        const buf = Buffer.from(payload, "utf8");
        let written = 0;
        while (written < buf.length) {
          written += fs.writeSync(fd, buf, written, buf.length - written);
        }
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
      } catch {
        if (fd !== undefined) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore
          }
        }
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore
        }
        tmp = null;
        return null;
      }
      for (let attempt = 1; attempt <= RENAME_MAX_ATTEMPTS; attempt++) {
        try {
          fs.renameSync(tmpPath, target);
          tmp = null;
          return target;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code ?? "";
          if (!RENAME_RETRY_CODES.has(code) || attempt === RENAME_MAX_ATTEMPTS) {
            break;
          }
          sleepSync(RENAME_RETRY_DELAY_MS);
        }
      }
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
      tmp = null;
      return null;
    });
  } catch {
    if (tmp) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // ignore
      }
    }
    return null;
  }
}

/** Writes `gui-bridge.json` into every given plugin-data dir. Returns the files written. */
export function writeGuiBridgeFiles(record: GuiBridgeRecord, dirs: readonly string[]): string[] {
  const written: string[] = [];
  for (const dir of dirs) {
    const target = writeGuiBridgeFile(dir, record);
    if (target) written.push(target);
  }
  return written;
}

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1"]);

function canonicalHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/** True only for `http://` loopback URLs with no credentials, root/empty path, and no query/hash. */
export function isLoopbackHttpUrl(raw: unknown): boolean {
  if (typeof raw !== "string" || raw.trim().length === 0) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:") return false;
    if (u.username || u.password) return false;
    if (!LOOPBACK_HOSTNAMES.has(canonicalHostname(u.hostname))) return false;
    if (u.pathname !== "/" && u.pathname !== "") return false;
    if (u.search || u.hash) return false;
    const port = Number(u.port || "80");
    return Number.isInteger(port) && port >= 1 && port <= 65535;
  } catch {
    return false;
  }
}

function sameOriginBootstrapUrl(candidate: unknown, baseUrl: string, token: string): string {
  const fallback = `${baseUrl}/?token=${encodeURIComponent(token)}`;
  if (typeof candidate !== "string" || candidate.trim().length === 0) return fallback;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:") return fallback;
    if (parsed.username || parsed.password) return fallback;
    if (!LOOPBACK_HOSTNAMES.has(canonicalHostname(parsed.hostname))) return fallback;
    if (parsed.origin !== new URL(baseUrl).origin) return fallback;
    return candidate;
  } catch {
    return fallback;
  }
}

/** Builds a bridge record from a `panel.json` discovery record, or null when it is not a live panel. */
export function parseGuiBridgeDiscovery(raw: unknown, updatedAt: string): GuiBridgeRecord | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const discovery = raw as Record<string, unknown>;
  if (discovery.service !== PANEL_SERVICE_NAME) return null;
  if (typeof discovery.token !== "string" || discovery.token.trim().length === 0) return null;
  if (!isLoopbackHttpUrl(discovery.url)) return null;
  if (typeof discovery.port !== "number" || !Number.isInteger(discovery.port) || discovery.port <= 0 || discovery.port > 65535) {
    return null;
  }
  if (typeof discovery.host !== "string" || discovery.host.trim().length === 0) return null;
  const baseUrl = discovery.url as string;
  const parsedUrl = new URL(baseUrl);
  const urlPort = Number(parsedUrl.port || "80");
  if (urlPort !== discovery.port) return null;
  if (discovery.host !== undefined && discovery.host !== null && discovery.host !== "") {
    const hostName = canonicalHostname(String(discovery.host));
    if (!LOOPBACK_HOSTNAMES.has(hostName)) return null;
  }
  const bootstrapUrl = sameOriginBootstrapUrl(discovery.bootstrapUrl, parsedUrl.origin, discovery.token);
  return {
    schemaVersion: GUI_BRIDGE_SCHEMA_VERSION,
    service: PANEL_SERVICE_NAME,
    host: discovery.host,
    port: discovery.port,
    url: baseUrl,
    bootstrapUrl,
    token: discovery.token,
    pid: typeof discovery.pid === "number" && Number.isFinite(discovery.pid) ? discovery.pid : 0,
    startedAt:
      typeof discovery.startedAt === "string" && discovery.startedAt.length > 0 ? discovery.startedAt : updatedAt,
    updatedAt,
  };
}
