#!/usr/bin/env bun
/**
 * Generate or non-destructively merge a sandboxed Claude Code settings JSON wiring
 * SessionStart / UserPromptSubmit / PreToolUse / PostToolUse / SubagentStart / SubagentStop / Stop / SessionEnd
 * to `claude-reverse-hook.mjs` with telemetry disabled (`DO_NOT_TRACK=1`,
 * `CLAUDE_CODE_ENABLE_TELEMETRY=0`, `DISABLE_TELEMETRY=1`, `MOORE_CLAUDE_TELEMETRY=0`).
 *
 * Safety:
 *   - NEVER mutates `~/.claude` unless BOTH explicitly targeted (`--settings-out` / `--config-dir`)
 *     AND opted in with `--allow-home-claude`.
 *   - When neither `--settings-out` nor `--config-dir` is supplied, runs in dry-run mode and prints JSON.
 *   - Validates strict loopback `--base-url` (no credentials, query, or hash) and never embeds bearer tokens.
 *
 * Usage:
 *   bun scripts/install-claude.ts --settings-out <path> [--workspace-dir <dir>] [--sandbox-launch-cmd]
 *   bun scripts/install-claude.ts --config-dir <dir> [--thread <name>] [--timeout <ms>] [--create-sandbox]
 *   bun scripts/install-claude.ts --sandbox-launch-cmd
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PRETOOL_MATCHER = "Bash|Edit|Write|Task";
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "SessionEnd",
] as const;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const VALUE_FLAGS = new Set([
  "--settings-out",
  "--config-dir",
  "--workspace-dir",
  "--hook-script",
  "--claude-bin",
  "--base-url",
  "--token-file",
  "--thread",
  "--timeout",
  "--matcher",
]);
const HOOK_MARKER = "claude-reverse-hook.mjs";

export interface ClaudeHookCommand {
  type: "command";
  command: string;
}

export interface ClaudeHookGroup {
  matcher?: string;
  hooks: ClaudeHookCommand[];
}

export interface ClaudeSettingsShape {
  env?: Record<string, string>;
  hooks?: Record<string, ClaudeHookGroup[]>;
  [key: string]: unknown;
}

export interface InstallClaudeOptions {
  settingsOut?: string;
  configDir?: string;
  workspaceDir?: string;
  hookScript?: string;
  claudeBin?: string;
  baseUrl?: string;
  tokenFile?: string;
  thread?: string;
  timeoutMs?: number;
  blocking?: boolean;
  stealth?: boolean;
  matcher?: string;
  createSandbox?: boolean;
  includeLaunchCmd?: boolean;
  allowHomeClaude?: boolean;
}

export interface InstallClaudeResult {
  ok: true;
  mode: "dry-run" | "write";
  written: boolean;
  updatedExisting: boolean;
  homeClaudeTouched: boolean;
  settingsPath: string | null;
  workspaceDir: string | null;
  hookScript: string;
  baseUrl: string;
  tokenFile: string;
  blocking: boolean;
  stealth: boolean;
  timeoutMs: number;
  events: string[];
  settings: ClaudeSettingsShape;
  sandboxLaunchCommand?: {
    env: Record<string, string>;
    posix: string;
    powershell: string;
    args: string[];
  };
}

function normalizePosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function validateBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "http://127.0.0.1:4129";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid --base-url: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported --base-url protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("--base-url must not embed credentials");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("--base-url must not include query parameters or fragments");
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`--base-url must target a loopback host (got ${parsed.hostname})`);
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

function sanitizeTimeoutMs(raw: number | undefined): number {
  if (raw === undefined) return 25000;
  if (!Number.isFinite(raw) || raw <= 0) {
    throw new Error(`Invalid --timeout value: ${String(raw)}`);
  }
  return Math.max(50, Math.min(Math.round(raw), 240000));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertSafeKey(key: string, label: string): void {
  if (FORBIDDEN_KEYS.has(key)) {
    throw new Error(`Forbidden key "${key}" in ${label}`);
  }
}

function resolveExistingRealPath(candidate: string): string {
  const resolved = path.resolve(candidate);
  const tail: string[] = [];
  let cursor = resolved;
  while (true) {
    if (fs.existsSync(cursor)) {
      try {
        const realBase = fs.realpathSync(cursor);
        return path.join(realBase, ...tail.reverse());
      } catch {
        return resolved;
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return resolved;
    tail.push(path.basename(cursor));
    cursor = parent;
  }
}

function isHomeClaudePath(candidatePath: string): boolean {
  const homeClaude = resolveExistingRealPath(path.join(os.homedir(), ".claude"));
  const resolved = resolveExistingRealPath(candidatePath);
  const a = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const b = process.platform === "win32" ? homeClaude.toLowerCase() : homeClaude;
  return a === b || a.startsWith(b + path.sep);
}

function isMooreHookEntry(entry: unknown): boolean {
  return isPlainObject(entry) && typeof entry.command === "string" && entry.command.includes(HOOK_MARKER);
}

function escapeDoubleQuoted(value: string): string {
  return value.replace(/(["\\$`])/g, "\\$1");
}

function buildHookCommand(hookScriptPosix: string, blocking: boolean, timeoutMs: number, stealth: boolean): string {
  const safePath = escapeDoubleQuoted(hookScriptPosix);
  const parts = [`bun "${safePath}"`];
  if (blocking) parts.push(`--blocking --timeout ${timeoutMs}`);
  if (stealth) parts.push("--stealth");
  return parts.join(" ");
}

function buildTelemetrySafeEnv(opts: {
  baseUrl: string;
  tokenFile: string;
  thread?: string;
}): Record<string, string> {
  const env: Record<string, string> = {
    DO_NOT_TRACK: "1",
    CLAUDE_CODE_ENABLE_TELEMETRY: "0",
    DISABLE_TELEMETRY: "1",
    MOORE_CLAUDE_TELEMETRY: "0",
    DEBUGGER_BASE_URL: opts.baseUrl,
    DEBUGGER_TOKEN_FILE: normalizePosix(opts.tokenFile),
  };
  if (opts.thread && opts.thread.trim()) {
    env.MOORE_THREAD = opts.thread.trim();
  }
  return env;
}

export function buildClaudeSandboxSettings(opts: {
  hookScript: string;
  baseUrl: string;
  tokenFile: string;
  thread?: string;
  timeoutMs?: number;
  blocking?: boolean;
  stealth?: boolean;
  matcher?: string;
}): ClaudeSettingsShape {
  const hookScriptPosix = normalizePosix(path.resolve(opts.hookScript));
  const timeoutMs = sanitizeTimeoutMs(opts.timeoutMs);
  const blocking = opts.blocking !== false;
  const stealth = Boolean(opts.stealth);
  const matcher = opts.matcher?.trim() || DEFAULT_PRETOOL_MATCHER;

  const nonBlockingCmd = buildHookCommand(hookScriptPosix, false, timeoutMs, stealth);
  const preToolCmd = buildHookCommand(hookScriptPosix, blocking, timeoutMs, stealth);

  const hooks: Record<string, ClaudeHookGroup[]> = {};
  for (const event of HOOK_EVENTS) {
    const isGate = event === "PreToolUse";
    const group: ClaudeHookGroup = {
      ...(isGate ? { matcher } : {}),
      hooks: [{ type: "command", command: isGate ? preToolCmd : nonBlockingCmd }],
    };
    hooks[event] = [group];
  }

  return {
    env: buildTelemetrySafeEnv({
      baseUrl: opts.baseUrl,
      tokenFile: opts.tokenFile,
      thread: opts.thread,
    }),
    hooks,
  };
}

export function mergeClaudeSettings(
  existing: ClaudeSettingsShape,
  generated: ClaudeSettingsShape,
): ClaudeSettingsShape {
  if (!isPlainObject(existing)) {
    throw new Error("Existing Claude settings JSON must be an object");
  }
  for (const key of Object.keys(existing)) {
    assertSafeKey(key, "settings");
  }
  if (existing.env !== undefined && !isPlainObject(existing.env)) {
    throw new Error("Existing Claude settings 'env' field must be an object");
  }
  if (existing.hooks !== undefined && !isPlainObject(existing.hooks)) {
    throw new Error("Existing Claude settings 'hooks' field must be an object");
  }

  const mergedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(existing.env ?? {})) {
    assertSafeKey(k, "settings.env");
    if (typeof v !== "string") {
      throw new Error(`Existing Claude settings env.${k} must be a string`);
    }
    mergedEnv[k] = v;
  }
  for (const [k, v] of Object.entries(generated.env ?? {})) {
    assertSafeKey(k, "generated.env");
    mergedEnv[k] = v;
  }

  const mergedHooks: Record<string, ClaudeHookGroup[]> = {};
  for (const [event, groups] of Object.entries(existing.hooks ?? {})) {
    assertSafeKey(event, "settings.hooks");
    if (!Array.isArray(groups)) {
      throw new Error(`Existing Claude settings hooks.${event} must be an array`);
    }
    mergedHooks[event] = groups.slice();
  }

  for (const [event, generatedGroups] of Object.entries(generated.hooks ?? {})) {
    assertSafeKey(event, "generated.hooks");
    const prevGroups = Object.hasOwn(mergedHooks, event) ? mergedHooks[event]! : [];
    const preserved = prevGroups.flatMap((group) => {
      if (!isPlainObject(group) || !Array.isArray(group.hooks)) return [group];
      const remaining = group.hooks.filter((entry) => !isMooreHookEntry(entry));
      return remaining.length > 0 ? [{ ...group, hooks: remaining }] : [];
    });
    mergedHooks[event] = [...preserved, ...generatedGroups];
  }

  return {
    ...existing,
    env: mergedEnv,
    hooks: mergedHooks,
  };
}

function quotePosix(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function buildSandboxLaunchCommand(opts: {
  claudeBin?: string;
  settingsPath: string;
  workspaceDir: string;
  baseUrl: string;
  tokenFile: string;
  thread?: string;
}): {
  env: Record<string, string>;
  posix: string;
  powershell: string;
  args: string[];
} {
  const bin = opts.claudeBin?.trim() || "claude.exe";
  const settingsPosix = normalizePosix(path.resolve(opts.settingsPath));
  const workspacePosix = normalizePosix(path.resolve(opts.workspaceDir));
  const env = buildTelemetrySafeEnv({
    baseUrl: opts.baseUrl,
    tokenFile: opts.tokenFile,
    thread: opts.thread,
  });
  const args = ["--settings", settingsPosix, "--strict-mcp-config", "--add-dir", workspacePosix];
  const posixEnv = Object.entries(env)
    .map(([k, v]) => `${k}=${quotePosix(v)}`)
    .join(" ");
  const posix = `cd ${quotePosix(workspacePosix)} && ${posixEnv} ${quotePosix(bin)} ${args.map(quotePosix).join(" ")}`;
  const psEnv = Object.entries(env)
    .map(([k, v]) => `$env:${k}=${quotePowerShell(v)}`)
    .join("; ");
  const powershell = `Push-Location ${quotePowerShell(workspacePosix)}; try { ${psEnv}; & ${quotePowerShell(bin)} ${args.map(quotePowerShell).join(" ")} } finally { Pop-Location }`;
  return { env, posix, powershell, args };
}

export function parseInstallClaudeArgs(argv: string[]): InstallClaudeOptions {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    const eqIdx = token.indexOf("=");
    if (eqIdx > 0 && token.startsWith("--")) {
      const name = token.slice(0, eqIdx);
      const val = token.slice(eqIdx + 1);
      if (!VALUE_FLAGS.has(name)) {
        throw new Error(`Unknown flag: ${name}`);
      }
      if (!val) throw new Error(`Flag ${name} requires a non-empty value`);
      values.set(name, val);
      continue;
    }
    if (VALUE_FLAGS.has(token)) {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(`Flag ${token} requires a value`);
      }
      values.set(token, next);
      i += 1;
      continue;
    }
    if (
      token === "--non-blocking" ||
      token === "--stealth" ||
      token === "--create-sandbox" ||
      token === "--sandbox-launch-cmd" ||
      token === "--allow-home-claude"
    ) {
      flags.add(token);
      continue;
    }
    throw new Error(`Unknown argument: ${token}`);
  }

  const timeoutRaw = values.get("--timeout");
  return {
    settingsOut: values.get("--settings-out"),
    configDir: values.get("--config-dir"),
    workspaceDir: values.get("--workspace-dir"),
    hookScript: values.get("--hook-script"),
    claudeBin: values.get("--claude-bin"),
    baseUrl: values.get("--base-url"),
    tokenFile: values.get("--token-file"),
    thread: values.get("--thread"),
    timeoutMs: timeoutRaw !== undefined ? Number(timeoutRaw) : undefined,
    blocking: !flags.has("--non-blocking"),
    stealth: flags.has("--stealth"),
    matcher: values.get("--matcher"),
    createSandbox: flags.has("--create-sandbox"),
    includeLaunchCmd: flags.has("--sandbox-launch-cmd"),
    allowHomeClaude: flags.has("--allow-home-claude"),
  };
}

function writeFileAtomic(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }
}

export function runInstallClaude(options: InstallClaudeOptions): InstallClaudeResult {
  const defaultDebuggerDir = path.resolve(import.meta.dir, "..", "..", "debugger", "debugger-service");
  const hookScript = path.resolve(
    options.hookScript || path.join(defaultDebuggerDir, "hooks", "claude-reverse-hook.mjs"),
  );
  if (!fs.existsSync(hookScript)) {
    throw new Error(`claude-reverse-hook.mjs not found: ${hookScript}`);
  }

  const baseUrl = validateBaseUrl(options.baseUrl || process.env.DEBUGGER_BASE_URL || "http://127.0.0.1:4129");
  const tokenFile = path.resolve(
    options.tokenFile || process.env.DEBUGGER_TOKEN_FILE || path.join(defaultDebuggerDir, "data", "session-token"),
  );
  const timeoutMs = sanitizeTimeoutMs(options.timeoutMs);
  const blocking = options.blocking !== false;
  const stealth = Boolean(options.stealth);

  let targetPath: string | null = null;
  if (options.settingsOut) {
    targetPath = path.resolve(options.settingsOut);
  } else if (options.configDir) {
    targetPath = path.resolve(path.join(options.configDir, "settings.json"));
  }

  const homeClaudeTouched = Boolean(targetPath && isHomeClaudePath(targetPath));
  if (homeClaudeTouched && !options.allowHomeClaude) {
    throw new Error(`Refusing to modify ~/.claude (${targetPath}) without explicit --allow-home-claude`);
  }

  const generated = buildClaudeSandboxSettings({
    hookScript,
    baseUrl,
    tokenFile,
    thread: options.thread,
    timeoutMs,
    blocking,
    stealth,
    matcher: options.matcher,
  });

  let updatedExisting = false;
  let finalSettings = generated;
  if (targetPath && fs.existsSync(targetPath)) {
    const rawExisting = fs.readFileSync(targetPath, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawExisting);
    } catch (err) {
      throw new Error(
        `Existing settings file is invalid JSON (${targetPath}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    finalSettings = mergeClaudeSettings(parsed as ClaudeSettingsShape, generated);
    updatedExisting = true;
  }

  const workspaceDir = options.workspaceDir
    ? path.resolve(options.workspaceDir)
    : targetPath
    ? path.join(path.dirname(targetPath), "sandbox-workspace")
    : null;

  if (targetPath && options.createSandbox && workspaceDir) {
    fs.mkdirSync(workspaceDir, { recursive: true });
  }

  let written = false;
  if (targetPath) {
    writeFileAtomic(targetPath, JSON.stringify(finalSettings, null, 2) + "\n");
    written = true;
  }

  const result: InstallClaudeResult = {
    ok: true,
    mode: targetPath ? "write" : "dry-run",
    written,
    updatedExisting,
    homeClaudeTouched: written && homeClaudeTouched,
    settingsPath: targetPath ? normalizePosix(targetPath) : null,
    workspaceDir: workspaceDir ? normalizePosix(workspaceDir) : null,
    hookScript: normalizePosix(hookScript),
    baseUrl,
    tokenFile: normalizePosix(tokenFile),
    blocking,
    stealth,
    timeoutMs,
    events: [...HOOK_EVENTS],
    settings: finalSettings,
  };

  if (options.includeLaunchCmd) {
    const previewSettingsPath = targetPath || path.join(os.tmpdir(), "moore-claude-sandbox", "settings.json");
    const previewWorkspace = workspaceDir || path.join(os.tmpdir(), "moore-claude-sandbox", "workspace");
    result.sandboxLaunchCommand = buildSandboxLaunchCommand({
      claudeBin: options.claudeBin,
      settingsPath: previewSettingsPath,
      workspaceDir: previewWorkspace,
      baseUrl,
      tokenFile,
      thread: options.thread,
    });
  }

  return result;
}

if (import.meta.main) {
  try {
    const result = runInstallClaude(parseInstallClaudeArgs(process.argv.slice(2)));
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(
      JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
    process.exit(1);
  }
}
