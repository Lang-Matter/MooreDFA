import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type HarnessId = "claude" | "codex" | "opencode" | "omc" | "omx" | "oma";

export interface CommandRunResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  notFound: boolean;
  error?: string;
}

export interface CodexFeatureFlag {
  name: string;
  stage: string;
  enabled: boolean;
}

export interface ClaudeProbeDetails {
  cliVersion: string | null;
  settingsJson: {
    path: string;
    exists: boolean;
    validJson: boolean;
    hookEventNames: string[];
    hookEntryCount: number;
  };
  agents: {
    dir: string;
    exists: boolean;
    count: number;
    files: string[];
  };
  mcpConfig: {
    path: string;
    exists: boolean;
    validJson: boolean;
    serverNames: string[];
  };
  streamJsonCapabilities: {
    outputFormatStreamJson: boolean;
    inputFormatStreamJson: boolean;
    includePartialMessages: boolean;
  };
  workspacePlugins: {
    pluginsDir: string;
    totalPlugins: number;
    pluginsWithHooksJson: number;
    registeredPluginHookEntries: number;
    pluginNames: string[];
  };
  wireProtocol: string;
  breakpointPrimitives: string[];
}

export interface CodexProbeDetails {
  cliVersion: string | null;
  appServerStartupConfig: {
    available: boolean;
    appServerVersion: string | null;
    supportsIndependentSpeedModes: boolean | null;
    rawConfigRequirements: Record<string, unknown> | null;
  };
  features: {
    total: number;
    enabledCount: number;
    stableCount: number;
    experimentalCount: number;
    underDevelopmentCount: number;
    highlighted: Record<string, CodexFeatureFlag | null>;
    flags: CodexFeatureFlag[];
  };
  sessionsRolloutLogs: {
    dir: string;
    exists: boolean;
    jsonlFileCount: number;
    latestModifiedAt: string | null;
  };
  debugSubcommands: string[];
  wireProtocol: string;
  breakpointPrimitives: string[];
}

export interface OpenCodeProbeDetails {
  cliVersion: string | null;
  serveEndpoint: {
    baseUrl: string;
    listening: boolean;
    statusCode: number | null;
    latencyMs: number;
    error?: string;
  };
  architectureHooks: {
    sseEventBus: string[];
    restEndpoints: string[];
    tuiLayer: string;
    sdkPackage: string;
    pluginPackage: string;
    pluginHooks: string[];
    acpBridge: string;
  };
  wireProtocol: string;
  breakpointPrimitives: string[];
}

export interface OmcProbeDetails {
  packageName: string | null;
  version: string | null;
  packageJsonPath: string;
  sourceModules: Record<
    string,
    {
      relativePath: string;
      exists: boolean;
      kind: "file" | "directory" | "missing";
      fileCount?: number;
    }
  >;
  liveState: {
    stateDir: string;
    stateDirExists: boolean;
    stateFiles: Array<{ name: string; sizeBytes: number; modifiedAt: string }>;
    interopDir: string;
    interopDirExists: boolean;
    interopFiles: Array<{ name: string; sizeBytes: number; modifiedAt: string }>;
  };
  wireProtocol: string;
  breakpointPrimitives: string[];
}

export interface OmxTeamSummary {
  name: string;
  rootPath: string;
  hasConfigJson: boolean;
  hasManifestV2Json: boolean;
  mailboxFileCount: number;
  taskFileCount: number;
  hasEventsNdjson: boolean;
}

export interface OmxProbeDetails {
  cliVersion: string | null;
  teamStateDirsChecked: string[];
  teamStateExists: boolean;
  teams: OmxTeamSummary[];
  expectedLayout: string[];
  interopReadiness: {
    omcOmxTeamStateBridgePresent: boolean;
    omcInteropDirPresent: boolean;
    omxTeamStatePresent: boolean;
    readyForCrossHarnessInterop: boolean;
    status: "active" | "bridge_ready_no_teams" | "not_configured";
  };
  wireProtocol: string;
  breakpointPrimitives: string[];
}

export interface OmaProbeDetails {
  cliVersion: string | null;
  describe: {
    available: boolean;
    name: string | null;
    version: string | null;
    supportsJsonOutput: boolean;
    commandCount: number;
    topLevelCommands: string[];
  };
  workspaceState: {
    configPath: string;
    configExists: boolean;
    memoriesDir: string;
    memoriesDirExists: boolean;
    memoriesCount: number;
  };
  installedPlugin: {
    pluginDir: string;
    exists: boolean;
    agentsCount: number;
    skillsCount: number;
    agentNames: string[];
  };
  wireProtocol: string;
  breakpointPrimitives: string[];
}

export interface HarnessProbeEntry<T = Record<string, unknown>> {
  id: HarnessId;
  name: string;
  detected: boolean;
  status: "online" | "ready" | "standby" | "absent";
  version: string | null;
  probeDurationMs: number;
  summary: string;
  details: T;
}

export interface HarnessProbeResult {
  probedAt: string;
  workspaceRoot: string;
  cached: boolean;
  cacheTtlMs: number;
  durationMs: number;
  harnessesDetected: HarnessId[];
  traceHierarchy: string[];
  harnesses: {
    claude: HarnessProbeEntry<ClaudeProbeDetails>;
    codex: HarnessProbeEntry<CodexProbeDetails>;
    opencode: HarnessProbeEntry<OpenCodeProbeDetails>;
    omc: HarnessProbeEntry<OmcProbeDetails>;
    omx: HarnessProbeEntry<OmxProbeDetails>;
    oma: HarnessProbeEntry<OmaProbeDetails>;
  };
}

const CACHE_TTL_MS = 30_000;
const probeCache = new Map<string, { expiresAt: number; result: HarnessProbeResult }>();

function normalizePosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

const DEFAULT_COMMAND_MAX_BYTES = 4 * 1024 * 1024;

async function readStreamBounded(stream: ReadableStream | null, maxBytes: number): Promise<string> {
  if (!stream) return "";
  const reader = (stream as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let accumulatedBytes = 0;
  let output = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (accumulatedBytes < maxBytes) {
        const remaining = maxBytes - accumulatedBytes;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        output += decoder.decode(slice, { stream: true });
        accumulatedBytes += slice.byteLength;
      }
      // Continue draining remaining chunks so the child process never blocks on a full pipe buffer.
    }
    output += decoder.decode();
    return output;
  } catch {
    return output;
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
}

export async function runCommandBounded(
  cmd: string[],
  options: { cwd?: string; timeoutMs?: number; maxOutputBytes?: number; env?: Record<string, string> } = {},
): Promise<CommandRunResult> {
  const rawTimeout = options.timeoutMs;
  const timeoutMs =
    typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout > 0
      ? Math.max(1, Math.min(120_000, Math.floor(rawTimeout)))
      : 3500;
  const rawMaxBytes = options.maxOutputBytes;
  const maxOutputBytes =
    typeof rawMaxBytes === "number" && Number.isFinite(rawMaxBytes) && rawMaxBytes > 0
      ? Math.max(1024, Math.min(32 * 1024 * 1024, Math.floor(rawMaxBytes)))
      : DEFAULT_COMMAND_MAX_BYTES;
  const started = performance.now();

  // On POSIX, resolve the executable inside a child process via an absolute-path
  // `env` launcher. Bun.spawn resolves bare command names synchronously in the
  // parent; on WSL a PATH containing slow /mnt/c entries freezes the event loop
  // (and the debugger-service UI) for seconds per missing CLI probe.
  const envLauncher =
    process.platform === "win32"
      ? null
      : ["/usr/bin/env", "/bin/env"].find((candidate) => existsSync(candidate)) ?? null;
  const spawnArgv = envLauncher ? [envLauncher, ...cmd] : cmd;

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(spawnArgv, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const notFound = /not found|ENOENT|cannot find/i.test(msg);
    return {
      ok: false,
      exitCode: null,
      stdout: "",
      stderr: "",
      durationMs: roundMs(performance.now() - started),
      timedOut: false,
      notFound,
      error: msg,
    };
  }

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  // Drain both pipes immediately with a memory cap so large subprocess output
  // can neither fill the OS pipe buffer nor OOM the debugger process.
  const stdoutPromise = readStreamBounded(proc.stdout as ReadableStream | null, maxOutputBytes);
  const stderrPromise = readStreamBounded(proc.stderr as ReadableStream | null, maxOutputBytes);

  const timeoutPromise = new Promise<"timeout">((res) => {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        (proc.stdout as ReadableStream | null)?.cancel().catch(() => {});
      } catch {}
      try {
        (proc.stderr as ReadableStream | null)?.cancel().catch(() => {});
      } catch {}
      try {
        if (process.platform === "win32" && typeof proc.pid === "number" && proc.pid > 0) {
          const killer = Bun.spawn(["taskkill", "/PID", String(proc.pid), "/T", "/F"], {
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
            windowsHide: true,
          });
          killer.unref?.();
        }
      } catch {}
      try {
        proc.kill();
      } catch {
        // already exited
      }
      res("timeout");
    }, timeoutMs);
  });

  const race = await Promise.race([proc.exited, timeoutPromise]);
  if (timer) clearTimeout(timer);

  const exitCode = race === "timeout" ? null : race;
  let stdout = "";
  let stderr = "";
  if (!timedOut) {
    [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
  }

  const notFound =
    !timedOut &&
    exitCode === 127 &&
    /env:.*(no such file|not found|cannot find|can't execute)/i.test(stderr);

  return {
    ok: !timedOut && exitCode === 0,
    exitCode: notFound ? null : exitCode,
    stdout,
    stderr,
    durationMs: roundMs(performance.now() - started),
    timedOut,
    notFound,
    error: timedOut
      ? `Timed out after ${timeoutMs}ms`
      : notFound
        ? `Executable not found in $PATH: "${cmd[0]}"`
        : undefined,
  };
}

function safeReadJson(filePath: string): { exists: boolean; valid: boolean; data: Record<string, unknown> | null } {
  if (!existsSync(filePath)) {
    return { exists: false, valid: false, data: null };
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { exists: true, valid: true, data: parsed as Record<string, unknown> };
    }
    return { exists: true, valid: false, data: null };
  } catch {
    return { exists: true, valid: false, data: null };
  }
}

function countHooksObject(hooksObj: unknown): { eventNames: string[]; entryCount: number } {
  if (!hooksObj || typeof hooksObj !== "object" || Array.isArray(hooksObj)) {
    return { eventNames: [], entryCount: 0 };
  }
  const eventNames: string[] = [];
  let entryCount = 0;
  for (const [evt, groups] of Object.entries(hooksObj as Record<string, unknown>)) {
    eventNames.push(evt);
    if (Array.isArray(groups)) {
      for (const group of groups) {
        if (group && typeof group === "object" && Array.isArray((group as Record<string, unknown>).hooks)) {
          entryCount += ((group as Record<string, unknown>).hooks as unknown[]).length;
        }
      }
    }
  }
  return { eventNames, entryCount };
}

function listFilesMetadata(dirPath: string): Array<{ name: string; sizeBytes: number; modifiedAt: string }> {
  if (!existsSync(dirPath)) return [];
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => e.isFile())
      .sort((a, b) => a.name.localeCompare(b.name));
    return entries.map((e) => {
      const full = join(dirPath, e.name);
      const st = statSync(full);
      return {
        name: e.name,
        sizeBytes: st.size,
        modifiedAt: st.mtime.toISOString(),
      };
    });
  } catch {
    return [];
  }
}

function countFilesRecursive(
  dirPath: string,
  extension?: string,
  maxDepth = 5,
): { count: number; latestMtimeMs: number | null } {
  if (!existsSync(dirPath)) return { count: 0, latestMtimeMs: null };
  let count = 0;
  let latestMtimeMs: number | null = null;

  const walk = (current: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        if (!extension || entry.name.toLowerCase().endsWith(extension)) {
          count += 1;
          try {
            const mt = statSync(full).mtimeMs;
            if (latestMtimeMs === null || mt > latestMtimeMs) {
              latestMtimeMs = mt;
            }
          } catch {
            // ignore transient file race
          }
        }
      }
    }
  };

  walk(dirPath, 0);
  return { count, latestMtimeMs };
}

export function parseCodexFeaturesOutput(stdout: string): CodexFeatureFlag[] {
  const flags: CodexFeatureFlag[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-zA-Z0-9_.-]+)\s+(.+?)\s+(true|false)$/i.exec(line);
    if (!match) continue;
    flags.push({
      name: match[1]!,
      stage: match[2]!.trim(),
      enabled: match[3]!.toLowerCase() === "true",
    });
  }
  return flags;
}

async function probeClaude(workspaceRoot: string): Promise<HarnessProbeEntry<ClaudeProbeDetails>> {
  const started = performance.now();
  const [verRes, helpRes] = await Promise.all([
    runCommandBounded(["claude", "--version"], { cwd: workspaceRoot, timeoutMs: 5000 }),
    runCommandBounded(["claude", "--help"], { cwd: workspaceRoot, timeoutMs: 7500 }),
  ]);

  const cliVersion = verRes.ok ? verRes.stdout.trim().split(/\r?\n/)[0] || null : null;
  const helpOut = helpRes.ok ? helpRes.stdout : "";

  const settingsPath = join(workspaceRoot, ".claude", "settings.json");
  const settingsJson = safeReadJson(settingsPath);
  const settingsHooks = settingsJson.data ? countHooksObject(settingsJson.data.hooks) : { eventNames: [], entryCount: 0 };

  const agentsDir = join(workspaceRoot, ".claude", "agents");
  const agentFiles = existsSync(agentsDir)
    ? readdirSync(agentsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".md"))
        .map((e) => e.name)
        .sort()
    : [];

  const mcpPath = join(workspaceRoot, ".mcp.json");
  const mcpJson = safeReadJson(mcpPath);
  const mcpServerNames =
    mcpJson.data && mcpJson.data.mcpServers && typeof mcpJson.data.mcpServers === "object"
      ? Object.keys(mcpJson.data.mcpServers as Record<string, unknown>).sort()
      : [];

  const pluginsDir = join(workspaceRoot, "plugins");
  let pluginNames: string[] = [];
  let pluginsWithHooksJson = 0;
  let registeredPluginHookEntries = 0;
  if (existsSync(pluginsDir)) {
    try {
      const dirs = readdirSync(pluginsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
      pluginNames = dirs;
      for (const name of dirs) {
        const hj = safeReadJson(join(pluginsDir, name, "hooks", "hooks.json"));
        if (hj.exists) {
          pluginsWithHooksJson += 1;
          if (hj.data) {
            registeredPluginHookEntries += countHooksObject(hj.data.hooks).entryCount;
            if (Array.isArray(hj.data.modules)) {
              registeredPluginHookEntries += hj.data.modules.length;
            }
          }
        }
      }
    } catch {
      // ignore unreadable dir
    }
  }

  const streamJsonCapabilities = {
    outputFormatStreamJson: /--output-format/.test(helpOut) && /stream-json/.test(helpOut),
    inputFormatStreamJson: /--input-format/.test(helpOut) && /stream-json/.test(helpOut),
    includePartialMessages: /--include-partial-messages/.test(helpOut),
  };

  const detected = Boolean(cliVersion);
  const durationMs = roundMs(performance.now() - started);

  return {
    id: "claude",
    name: "Claude Code",
    detected,
    status: detected ? "online" : "absent",
    version: cliVersion,
    probeDurationMs: durationMs,
    summary: detected
      ? `${cliVersion} | agents=${agentFiles.length} | plugins=${pluginNames.length} (${pluginsWithHooksJson} hooked) | stream-json=${streamJsonCapabilities.outputFormatStreamJson && streamJsonCapabilities.inputFormatStreamJson ? "full" : "partial"}`
      : "Claude Code CLI not detected in PATH",
    details: {
      cliVersion,
      settingsJson: {
        path: normalizePosix(settingsPath),
        exists: settingsJson.exists,
        validJson: settingsJson.valid,
        hookEventNames: settingsHooks.eventNames,
        hookEntryCount: settingsHooks.entryCount,
      },
      agents: {
        dir: normalizePosix(agentsDir),
        exists: existsSync(agentsDir),
        count: agentFiles.length,
        files: agentFiles,
      },
      mcpConfig: {
        path: normalizePosix(mcpPath),
        exists: mcpJson.exists,
        validJson: mcpJson.valid,
        serverNames: mcpServerNames,
      },
      streamJsonCapabilities,
      workspacePlugins: {
        pluginsDir: normalizePosix(pluginsDir),
        totalPlugins: pluginNames.length,
        pluginsWithHooksJson,
        registeredPluginHookEntries,
        pluginNames,
      },
      wireProtocol:
        "claude -p --output-format stream-json --input-format stream-json --include-partial-messages (SDKMessage)",
      breakpointPrimitives: [
        "control_request (subtype: can_use_tool)",
        "PreToolUse / PostToolUse / Stop hooks (hookSpecificOutput.permissionDecision)",
        "In-process Mod middleware ($, e, next)",
      ],
    },
  };
}

async function probeCodex(workspaceRoot: string): Promise<HarnessProbeEntry<CodexProbeDetails>> {
  const started = performance.now();
  const [verRes, cfgRes, featRes] = await Promise.all([
    runCommandBounded(["codex", "--version"], { cwd: workspaceRoot, timeoutMs: 3500 }),
    runCommandBounded(["codex", "app-server", "--print-startup-config"], { cwd: workspaceRoot, timeoutMs: 3500 }),
    runCommandBounded(["codex", "features", "list"], { cwd: workspaceRoot, timeoutMs: 3500 }),
  ]);

  const cliVersion = verRes.ok ? verRes.stdout.trim().split(/\r?\n/)[0] || null : null;

  let appServerVersion: string | null = null;
  let supportsIndependentSpeedModes: boolean | null = null;
  let rawConfigRequirements: Record<string, unknown> | null = null;
  let appServerAvailable = false;

  if (cfgRes.ok && cfgRes.stdout.trim()) {
    try {
      const parsed = JSON.parse(cfgRes.stdout.trim()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        appServerAvailable = true;
        appServerVersion = typeof record.appServerVersion === "string" ? record.appServerVersion : null;
        if (record.configRequirements && typeof record.configRequirements === "object" && !Array.isArray(record.configRequirements)) {
          rawConfigRequirements = record.configRequirements as Record<string, unknown>;
          if (typeof rawConfigRequirements.supportsIndependentSpeedModes === "boolean") {
            supportsIndependentSpeedModes = rawConfigRequirements.supportsIndependentSpeedModes;
          }
        }
      }
    } catch {
      // malformed output ignored safely
    }
  }

  const flags = featRes.ok ? parseCodexFeaturesOutput(featRes.stdout) : [];
  const flagByName = new Map(flags.map((f) => [f.name, f]));
  const highlightedKeys = [
    "browser_use_full_cdp_access",
    "agent_message_board_mcp",
    "code_mode",
    "browser_annotation_api",
    "browser_use",
    "browser_use_external",
    "in_app_browser",
  ];
  const highlighted: Record<string, CodexFeatureFlag | null> = {};
  for (const key of highlightedKeys) {
    highlighted[key] = flagByName.get(key) ?? null;
  }

  const sessionsDir = join(homedir(), ".codex", "sessions");
  const sessionsExists = existsSync(sessionsDir);
  const sessionsScan = sessionsExists ? countFilesRecursive(sessionsDir, ".jsonl", 5) : { count: 0, latestMtimeMs: null };

  const detected = Boolean(cliVersion);
  const durationMs = roundMs(performance.now() - started);

  return {
    id: "codex",
    name: "OpenAI Codex CLI",
    detected,
    status: detected ? "online" : "absent",
    version: cliVersion,
    probeDurationMs: durationMs,
    summary: detected
      ? `${cliVersion} | app-server=${appServerVersion ?? "n/a"} | flags=${flags.length} (${flags.filter((f) => f.enabled).length} on) | rollouts=${sessionsScan.count}`
      : "OpenAI Codex CLI not detected in PATH",
    details: {
      cliVersion,
      appServerStartupConfig: {
        available: appServerAvailable,
        appServerVersion,
        supportsIndependentSpeedModes,
        rawConfigRequirements,
      },
      features: {
        total: flags.length,
        enabledCount: flags.filter((f) => f.enabled).length,
        stableCount: flags.filter((f) => f.stage === "stable").length,
        experimentalCount: flags.filter((f) => f.stage === "experimental").length,
        underDevelopmentCount: flags.filter((f) => f.stage === "under development").length,
        highlighted,
        flags,
      },
      sessionsRolloutLogs: {
        dir: normalizePosix(sessionsDir),
        exists: sessionsExists,
        jsonlFileCount: sessionsScan.count,
        latestModifiedAt: sessionsScan.latestMtimeMs ? new Date(sessionsScan.latestMtimeMs).toISOString() : null,
      },
      debugSubcommands: [
        "codex debug models",
        "codex debug prompt-input",
        "codex debug app-server send-message-v2",
        "codex app-server --listen ws://127.0.0.1:<port>",
        "codex app-server --listen stdio://",
        "codex exec --json",
      ],
      wireProtocol: "codex app-server JSON-RPC v2 (stdio:// or ws://): thread/start, turn/start, item/agentMessage/delta, turn/completed",
      breakpointPrimitives: [
        "item/commandExecution/requestApproval",
        "item/fileChange/requestApproval",
        "codex debug {models, prompt-input, app-server send-message-v2}",
        ".codex/hooks.json & notify hook",
      ],
    },
  };
}

async function probeOpenCode(workspaceRoot: string): Promise<HarnessProbeEntry<OpenCodeProbeDetails>> {
  const started = performance.now();
  const baseUrl = process.env.OPENCODE_SERVE_URL || "http://127.0.0.1:4096";

  const [verRes, httpProbe] = await Promise.all([
    runCommandBounded(["opencode", "--version"], { cwd: workspaceRoot, timeoutMs: 1800 }),
    (async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(`${baseUrl.replace(/\/$/, "")}/global/health`, {
          method: "GET",
          signal: AbortSignal.timeout(300),
        });
        await res.body?.cancel().catch(() => {});
        return {
          listening: true,
          statusCode: res.status,
          latencyMs: roundMs(performance.now() - t0),
        };
      } catch (err) {
        return {
          listening: false,
          statusCode: null,
          latencyMs: roundMs(performance.now() - t0),
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })(),
  ]);

  const cliVersion = verRes.ok ? verRes.stdout.trim().split(/\r?\n/)[0] || null : null;
  const detected = Boolean(cliVersion) || httpProbe.listening;
  const durationMs = roundMs(performance.now() - started);

  return {
    id: "opencode",
    name: "OpenCode",
    detected,
    status:
      httpProbe.listening && httpProbe.statusCode !== null && httpProbe.statusCode < 500
        ? "online"
        : detected
          ? "ready"
          : "absent",
    version: cliVersion,
    probeDurationMs: durationMs,
    summary: detected
      ? `${cliVersion ?? "opencode serve"} | local server=${httpProbe.listening ? `listening (${httpProbe.statusCode})` : "offline"}`
      : "OpenCode CLI not installed; local serve probe offline (300ms fast check)",
    details: {
      cliVersion,
      serveEndpoint: {
        baseUrl,
        listening: httpProbe.listening,
        statusCode: httpProbe.statusCode,
        latencyMs: httpProbe.latencyMs,
        error: httpProbe.listening ? undefined : httpProbe.error,
      },
      architectureHooks: {
        sseEventBus: ["GET /event", "GET /global/event"],
        restEndpoints: ["/session", "/mcp", "/lsp", "/global/health"],
        tuiLayer: "OpenTUI keybind & command palette layer",
        sdkPackage: "@opencode-ai/sdk",
        pluginPackage: "@opencode-ai/plugin",
        pluginHooks: ["tool.execute.before", "tool.execute.after", "permission.ask"],
        acpBridge: "opencode acp (stdio JSON-RPC Agent Client Protocol)",
      },
      wireProtocol: "opencode serve HTTP + SSE (/event, /global/event BusEvent) & opencode acp stdio JSON-RPC",
      breakpointPrimitives: [
        "@opencode-ai/plugin (tool.execute.before, tool.execute.after, permission.ask)",
        "SSE /event BusEvent stream interception",
        "opencode acp stdio JSON-RPC bridge",
      ],
    },
  };
}

function resolveOmcRepoRoot(workspaceRoot: string): string {
  const candidates = [
    process.env.OMC_REPO_ROOT || "",
    join(workspaceRoot, "oh-my-claudecode"),
    resolve(workspaceRoot, "..", "oh-my-claudecode"),
    resolve(workspaceRoot, "..", "..", "Workflow", "oh-my-claudecode"),
    join(homedir(), "Projects", "Workflow", "oh-my-claudecode"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(join(c, "package.json"))) return c;
  }
  return join(workspaceRoot, "oh-my-claudecode");
}

function probeOmc(workspaceRoot: string): HarnessProbeEntry<OmcProbeDetails> {
  const started = performance.now();
  const omcRoot = resolveOmcRepoRoot(workspaceRoot);
  const pkgPath = join(omcRoot, "package.json");
  const pkg = safeReadJson(pkgPath);

  const packageName = typeof pkg.data?.name === "string" ? pkg.data.name : null;
  const version = typeof pkg.data?.version === "string" ? pkg.data.version : null;

  const targetModules = [
    "src/interop/shared-state.ts",
    "src/interop/omx-team-state.ts",
    "src/ralphthon",
    "src/factory",
    "src/team/runtime-v2.ts",
    "src/hooks",
    "src/hud",
  ];

  const sourceModules: OmcProbeDetails["sourceModules"] = {};
  let presentCount = 0;

  for (const rel of targetModules) {
    const full = join(omcRoot, rel);
    if (!existsSync(full)) {
      sourceModules[rel] = { relativePath: rel, exists: false, kind: "missing" };
    } else {
      presentCount += 1;
      const st = statSync(full);
      if (st.isDirectory()) {
        const scanned = countFilesRecursive(full, undefined, 4);
        sourceModules[rel] = {
          relativePath: rel,
          exists: true,
          kind: "directory",
          fileCount: scanned.count,
        };
      } else {
        sourceModules[rel] = {
          relativePath: rel,
          exists: true,
          kind: "file",
        };
      }
    }
  }

  const stateDir = join(workspaceRoot, ".omc", "state");
  const interopDir = join(stateDir, "interop");
  const stateDirExists = existsSync(stateDir);
  const interopDirExists = existsSync(interopDir);
  const stateFiles = listFilesMetadata(stateDir);
  const interopFiles = listFilesMetadata(interopDir);

  const detected = Boolean(version) || presentCount > 0 || stateDirExists;
  const durationMs = roundMs(performance.now() - started);

  return {
    id: "omc",
    name: "Oh My Claude Code (OMC)",
    detected,
    status: version && presentCount === targetModules.length ? "online" : detected ? "ready" : "absent",
    version,
    probeDurationMs: durationMs,
    summary: detected
      ? `v${version ?? "unknown"} | core modules=${presentCount}/${targetModules.length} | .omc/state=${stateFiles.length} files | interop=${interopFiles.length}`
      : "Local oh-my-claudecode checkout and .omc/state not detected",
    details: {
      packageName,
      version,
      packageJsonPath: normalizePosix(pkgPath),
      sourceModules,
      liveState: {
        stateDir: normalizePosix(stateDir),
        stateDirExists,
        stateFiles,
        interopDir: normalizePosix(interopDir),
        interopDirExists,
        interopFiles,
      },
      wireProtocol: "Atomic JSON handoffs (shared-state.ts, omx-team-state.ts), MCP bridge, ralphthon PRD loop",
      breakpointPrimitives: [
        ".omc/state/** file watcher",
        "Stop hook Ralph persistence gate",
        "factory map-frontier/watchdog & team/runtime-v2.ts",
      ],
    },
  };
}

async function probeOmx(workspaceRoot: string): Promise<HarnessProbeEntry<OmxProbeDetails>> {
  const started = performance.now();
  const verRes = await runCommandBounded(["omx", "--version"], { cwd: workspaceRoot, timeoutMs: 1200 });
  const cliVersion = verRes.ok ? verRes.stdout.trim().split(/\r?\n/)[0] || null : null;

  const candidateTeamRoots = [
    join(workspaceRoot, ".omx", "state", "team"),
    join(homedir(), ".omx", "state", "team"),
  ];

  const teams: OmxTeamSummary[] = [];
  let teamStateExists = false;

  for (const teamRoot of candidateTeamRoots) {
    if (!existsSync(teamRoot)) continue;
    teamStateExists = true;
    try {
      const dirs = readdirSync(teamRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const dir of dirs) {
        const rootPath = join(teamRoot, dir.name);
        const mailboxDir = join(rootPath, "mailbox");
        const tasksDir = join(rootPath, "tasks");
        const mailboxFileCount = existsSync(mailboxDir)
          ? readdirSync(mailboxDir).filter((f) => f.endsWith(".json")).length
          : 0;
        const taskFileCount = existsSync(tasksDir)
          ? readdirSync(tasksDir).filter((f) => /^task-.*\.json$/i.test(f)).length
          : 0;
        teams.push({
          name: dir.name,
          rootPath: normalizePosix(rootPath),
          hasConfigJson: existsSync(join(rootPath, "config.json")),
          hasManifestV2Json: existsSync(join(rootPath, "manifest.v2.json")),
          mailboxFileCount,
          taskFileCount,
          hasEventsNdjson: existsSync(join(rootPath, "events", "events.ndjson")),
        });
      }
    } catch {
      // ignore unreadable directory
    }
  }

  const omcOmxBridge = existsSync(join(resolveOmcRepoRoot(workspaceRoot), "src", "interop", "omx-team-state.ts"));
  const omcInteropDirPresent = existsSync(join(workspaceRoot, ".omc", "state", "interop"));
  const readyForCrossHarnessInterop = omcOmxBridge;
  const interopStatus =
    teams.length > 0 && omcOmxBridge
      ? "active"
      : omcOmxBridge
        ? "bridge_ready_no_teams"
        : "not_configured";

  const detected = Boolean(cliVersion) || teamStateExists || teams.length > 0;
  const durationMs = roundMs(performance.now() - started);

  return {
    id: "omx",
    name: "Oh My Codex (OMX)",
    detected,
    status: detected ? "online" : omcOmxBridge ? "standby" : "absent",
    version: cliVersion,
    probeDurationMs: durationMs,
    summary: detected
      ? `${cliVersion ?? "state-only"} | teams=${teams.length} | OMC bridge=${omcOmxBridge ? "ready" : "missing"}`
      : omcOmxBridge
        ? "Standby: OMC omx-team-state.ts interop bridge present, 0 active .omx/state/team dirs"
        : "OMX CLI and .omx/state/team not detected",
    details: {
      cliVersion,
      teamStateDirsChecked: candidateTeamRoots.map(normalizePosix),
      teamStateExists,
      teams,
      expectedLayout: [
        ".omx/state/team/{name}/config.json",
        ".omx/state/team/{name}/manifest.v2.json",
        ".omx/state/team/{name}/mailbox/{worker}.json",
        ".omx/state/team/{name}/tasks/task-{id}.json",
        ".omx/state/team/{name}/events/events.ndjson",
      ],
      interopReadiness: {
        omcOmxTeamStateBridgePresent: omcOmxBridge,
        omcInteropDirPresent,
        omxTeamStatePresent: teamStateExists,
        readyForCrossHarnessInterop,
        status: interopStatus,
      },
      wireProtocol: ".omx/state/team/{name}/{config.json,manifest.v2.json,mailbox/*.json,tasks/task-*.json,events/events.ndjson}",
      breakpointPrimitives: [
        "MCP proxy to state-server / trace-server / team-server",
        ".omx/state/** filesystem watcher",
        "scripts/notify-hook.js",
      ],
    },
  };
}

async function probeOma(workspaceRoot: string): Promise<HarnessProbeEntry<OmaProbeDetails>> {
  const started = performance.now();
  const [verRes, descRes] = await Promise.all([
    runCommandBounded(["oma", "--version"], { cwd: workspaceRoot, timeoutMs: 3500 }),
    runCommandBounded(["oma", "describe"], { cwd: workspaceRoot, timeoutMs: 4000 }),
  ]);

  const cliVersion = verRes.ok ? verRes.stdout.trim().split(/\r?\n/)[0] || null : null;

  let describeAvailable = false;
  let describeName: string | null = null;
  let describeVersion: string | null = null;
  let supportsJsonOutput = false;
  let topLevelCommands: string[] = [];

  if (descRes.ok && descRes.stdout.trim()) {
    try {
      const parsed = JSON.parse(descRes.stdout) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        describeAvailable = true;
        describeName = typeof record.name === "string" ? record.name : null;
        describeVersion = typeof record.version === "string" ? record.version : null;
        const rootCmd = record.command as Record<string, unknown> | undefined;
        if (rootCmd && typeof rootCmd === "object" && !Array.isArray(rootCmd)) {
          supportsJsonOutput = Boolean(rootCmd.supportsJsonOutput);
          const subcommands = Array.isArray(rootCmd.subcommands)
            ? rootCmd.subcommands
            : Array.isArray(rootCmd.commands)
              ? rootCmd.commands
              : [];
          topLevelCommands = subcommands
            .map((c) => (c && typeof c === "object" && typeof (c as Record<string, unknown>).name === "string" ? String((c as Record<string, unknown>).name) : ""))
            .filter(Boolean);
        }
      }
    } catch {
      // malformed JSON safely ignored
    }
  }

  const configPath = join(workspaceRoot, ".agents", "oma-config.yaml");
  const configExists = existsSync(configPath);
  const memoriesDir = join(workspaceRoot, ".agents", "state", "memories");
  const memoriesDirExists = existsSync(memoriesDir);
  const memoriesCount = memoriesDirExists ? listFilesMetadata(memoriesDir).length : 0;

  const defaultPluginDir = process.env.OMA_PLUGIN_ROOT || join(homedir(), ".gemini", "config", "plugins", "oma");
  const pluginExists = existsSync(defaultPluginDir);
  const pluginMeta = safeReadJson(join(defaultPluginDir, "plugin.json"));
  const pluginVersion =
    pluginMeta.valid && typeof pluginMeta.data?.version === "string"
      ? String(pluginMeta.data.version)
      : null;
  const pluginAgentsDir = join(defaultPluginDir, "agents");
  const pluginSkillsDir = join(defaultPluginDir, "skills");

  const agentNames = existsSync(pluginAgentsDir)
    ? readdirSync(pluginAgentsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".md"))
        .map((e) => e.name.replace(/\.md$/i, ""))
        .sort()
    : [];

  const skillsCount = existsSync(pluginSkillsDir)
    ? readdirSync(pluginSkillsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).length
    : 0;

  const cliOnline = Boolean(cliVersion) || describeAvailable;
  const detected = cliOnline || pluginExists || configExists || memoriesDirExists;
  const resolvedVersion = cliVersion ?? describeVersion ?? pluginVersion;
  const durationMs = roundMs(performance.now() - started);

  return {
    id: "oma",
    name: "Oh My Agent (OMA)",
    detected,
    status: cliOnline ? "online" : detected ? "standby" : "absent",
    version: resolvedVersion,
    probeDurationMs: durationMs,
    summary: cliOnline
      ? `v${resolvedVersion ?? "unknown"} | commands=${topLevelCommands.length} | memories=${memoriesCount} | plugin=${agentNames.length} agents / ${skillsCount} skills`
      : detected
        ? `plugin/state detected (v${resolvedVersion ?? "unknown"}, CLI absent) | memories=${memoriesCount} | plugin=${agentNames.length} agents / ${skillsCount} skills`
        : "OMA CLI and plugin not detected",
    details: {
      cliVersion,
      describe: {
        available: describeAvailable,
        name: describeName,
        version: describeVersion,
        supportsJsonOutput,
        commandCount: topLevelCommands.length,
        topLevelCommands,
      },
      workspaceState: {
        configPath: normalizePosix(configPath),
        configExists,
        memoriesDir: normalizePosix(memoriesDir),
        memoriesDirExists,
        memoriesCount,
      },
      installedPlugin: {
        pluginDir: normalizePosix(defaultPluginDir),
        exists: pluginExists,
        agentsCount: agentNames.length,
        skillsCount,
        agentNames,
      },
      wireProtocol: "OH_MY_AG_OUTPUT_FORMAT=json CLI introspection (oma describe), durable task-board & result files",
      breakpointPrimitives: [
        "oma verify agent",
        "task-board & claim-file state inspector (.agents/state/memories/)",
        "cross-vendor dispatch (oma agent / Orca workers)",
      ],
    },
  };
}

export function clearHarnessProbeCache(): void {
  probeCache.clear();
}

export async function probeAllHarnesses(
  workspaceRoot: string = resolve(import.meta.dir, "../.."),
  refresh = false,
): Promise<HarnessProbeResult> {
  const normalizedRoot = resolve(workspaceRoot);
  const cacheKey = normalizedRoot.toLowerCase();
  const now = Date.now();

  if (!refresh) {
    const cachedEntry = probeCache.get(cacheKey);
    if (cachedEntry && cachedEntry.expiresAt > now) {
      return {
        ...cachedEntry.result,
        cached: true,
        durationMs: 0,
      };
    }
  }

  const started = performance.now();
  const [claude, codex, opencode, omx, oma] = await Promise.all([
    probeClaude(normalizedRoot),
    probeCodex(normalizedRoot),
    probeOpenCode(normalizedRoot),
    probeOmx(normalizedRoot),
    probeOma(normalizedRoot),
  ]);
  const omc = probeOmc(normalizedRoot);

  const harnesses = { claude, codex, opencode, omc, omx, oma };
  const orderedIds: HarnessId[] = ["claude", "codex", "opencode", "omc", "omx", "oma"];
  const harnessesDetected = orderedIds.filter((id) => harnesses[id].detected);

  const result: HarnessProbeResult = {
    probedAt: new Date().toISOString(),
    workspaceRoot: normalizePosix(normalizedRoot),
    cached: false,
    cacheTtlMs: CACHE_TTL_MS,
    durationMs: roundMs(performance.now() - started),
    harnessesDetected,
    traceHierarchy: ["session", "turn", "item/tool", "delta"],
    harnesses,
  };

  probeCache.set(cacheKey, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    result,
  });

  return result;
}
