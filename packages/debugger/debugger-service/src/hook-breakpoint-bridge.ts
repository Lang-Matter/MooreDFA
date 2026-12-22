import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import {
  auditHooksConfig,
  dryRunHook,
  profileHookLatency,
  type DryRunOptions,
  type DryRunTrace,
  type LatencyProfileReport,
} from "../../plugins/omc-hook-debugger/src/hook-debugger.ts";
import type { ClaudeStepDebugger } from "./claude-step-debugger.ts";
import { evaluateShellPermission } from "../../../core-model/src/permission-evaluator.ts";

export class HookCommandPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HookCommandPolicyError";
  }
}

const BLOCKED_ENV_OVERRIDES = new Set([
  "PATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "BUN_OPTIONS",
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
  "COMSPEC",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "PYTHONHOME",
  "ELECTRON_RUN_AS_NODE",
  "BASH_ENV",
  "ENV",
  "PSMODULEPATH",
]);

const ALLOWED_SCRIPT_RUNNERS = new Set([
  "bun",
  "bun.exe",
  "node",
  "node.exe",
  "deno",
  "deno.exe",
  "tsx",
  "tsx.cmd",
  "python",
  "python3",
  "python.exe",
]);

const DANGEROUS_RUNNER_FLAGS = new Set([
  "-e",
  "--eval",
  "-c",
  "-p",
  "--print",
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "--preload",
  "-m",
  "--module",
  "--inspect",
  "--inspect-brk",
  "--env-file",
  "--config",
  "--cwd",
  "-i",
  "--interactive",
]);

const SHELL_META_RE = /[;&|`\r\n<>]|\$\(/;

function isPathInsideRoot(candidate: string, root: string): boolean {
  const normCandidate = process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const normRoot = process.platform === "win32" ? root.toLowerCase() : root;
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : normRoot + sep;
  return normCandidate === normRoot || normCandidate.startsWith(rootWithSep);
}

function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const len = command.length;
  while (i < len) {
    while (i < len && /\s/.test(command[i]!)) i++;
    if (i >= len) break;
    const ch = command[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let tok = "";
      while (i < len && command[i] !== quote) {
        if (command[i] === "\\" && command[i + 1] === quote) {
          tok += quote;
          i += 2;
        } else {
          tok += command[i]!;
          i++;
        }
      }
      if (i < len && command[i] === quote) i++;
      tokens.push(tok);
    } else {
      let tok = "";
      while (i < len && !/\s/.test(command[i]!)) {
        tok += command[i]!;
        i++;
      }
      tokens.push(tok);
    }
  }
  return tokens;
}

function isWorkspaceScriptCommand(command: string, resolvedRoot: string, resolvedCwd: string): boolean {
  if (SHELL_META_RE.test(command)) return false;
  const tokens = tokenizeCommand(command);
  if (tokens.length < 2) return false;
  const runner = basename(tokens[0]!).toLowerCase();
  if (!ALLOWED_SCRIPT_RUNNERS.has(runner)) return false;

  let scriptArg: string | null = null;
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.startsWith("-")) {
      const flagName = tok.split("=")[0]!.toLowerCase();
      if (DANGEROUS_RUNNER_FLAGS.has(flagName)) return false;
      continue;
    }
    scriptArg = tok;
    break;
  }
  if (!scriptArg) return false;

  const resolvedScript = resolve(resolvedCwd, scriptArg);
  if (!isPathInsideRoot(resolvedScript, resolvedRoot)) return false;
  if (!existsSync(resolvedScript) || !existsSync(resolvedRoot)) return false;
  try {
    const realScript = realpathSync(resolvedScript);
    const realRoot = realpathSync(resolvedRoot);
    if (!isPathInsideRoot(realScript, realRoot)) return false;
    if (!statSync(realScript).isFile()) return false;
  } catch {
    return false;
  }
  return true;
}

export function assertAllowedHookCommand(
  workspaceRoot: string,
  command: string,
  cwd?: string,
  env?: Record<string, string>,
): void {
  const resolvedRoot = resolve(workspaceRoot);
  if (typeof command !== "string" || !command.trim()) {
    throw new HookCommandPolicyError("Hook command must be a non-empty string");
  }
  const trimmed = command.trim();

  let resolvedCwd = resolvedRoot;
  if (cwd !== undefined && cwd !== "") {
    if (typeof cwd !== "string") {
      throw new HookCommandPolicyError("Hook cwd must be a string");
    }
    resolvedCwd = resolve(resolvedRoot, cwd);
    if (!isPathInsideRoot(resolvedCwd, resolvedRoot)) {
      throw new HookCommandPolicyError(`Hook cwd "${cwd}" resolves outside workspaceRoot`);
    }
  }

  if (env !== undefined) {
    if (!env || typeof env !== "object" || Array.isArray(env)) {
      throw new HookCommandPolicyError("Hook env must be a plain object");
    }
    for (const key of Object.keys(env)) {
      if (BLOCKED_ENV_OVERRIDES.has(key.toUpperCase())) {
        throw new HookCommandPolicyError(`Forbidden hook env override: "${key}"`);
      }
    }
  }

  const permission = evaluateShellPermission(trimmed, [], {
    tool: "Bash",
    cwd: resolvedCwd,
    mountTable: [{ root: resolvedRoot, verdict: "ask" }],
  });
  if (permission.verdict === "deny") {
    throw new HookCommandPolicyError(`Hook command blocked by permission evaluator: ${permission.reason}`);
  }
  if (
    permission.blockedBy === "metacharacter" ||
    permission.blockedBy === "fail_closed" ||
    permission.segments.length > 1
  ) {
    throw new HookCommandPolicyError(`${permission.reason}`);
  }

  if (isWorkspaceScriptCommand(trimmed, resolvedRoot, resolvedCwd)) {
    return;
  }

  let auditedCommands = new Set<string>();
  try {
    const audit = auditHooksConfig(resolvedRoot);
    auditedCommands = new Set(
      audit.configs.flatMap((cfg) => cfg.hooks.map((h) => h.command.trim())),
    );
  } catch {
    auditedCommands = new Set();
  }
  if (auditedCommands.has(trimmed)) {
    return;
  }

  throw new HookCommandPolicyError(
    `Hook command is not allowlisted (must match an audited workspace hook or invoke a script inside workspaceRoot): "${trimmed}"`,
  );
}

export interface HookDryRunRequest {
  command: string;
  event?: string;
  payload?: Record<string, unknown>;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  pluginRoot?: string;
  sessionId?: string;
}

export interface HookDryRunResult {
  ok: true;
  causalCutSeq: number;
  event: string;
  trace: DryRunTrace;
}

export async function runHookWithCausalCut(
  stepDebugger: ClaudeStepDebugger,
  workspaceRoot: string,
  req: HookDryRunRequest,
): Promise<HookDryRunResult> {
  assertAllowedHookCommand(workspaceRoot, req.command, req.cwd, req.env);
  const event = req.event || "PreToolUse";
  const payload = req.payload ?? { hook_event_name: event, session_id: req.sessionId || "dbg-dry-run" };
  const opts: DryRunOptions = {
    cwd: req.cwd || workspaceRoot,
    env: req.env,
    timeoutMs: req.timeoutMs ?? 8000,
    pluginRoot: req.pluginRoot,
  };

  const trace = await dryRunHook(req.command, payload, opts);
  const ingest = stepDebugger.ingestNdjsonStream(req.sessionId || "hook-dry-run", [
    JSON.stringify({
      type: "tool_use",
      name: `hook:${event}`,
      command: req.command,
      outcome: trace.outcome,
      exitCode: trace.exitCode,
      latencyMs: trace.latencyMs,
      reason: trace.reason,
    }),
  ]);

  return {
    ok: true,
    causalCutSeq: ingest.latestCausalCutSeq,
    event,
    trace,
  };
}

export async function profileHookWithCausalCut(
  stepDebugger: ClaudeStepDebugger,
  workspaceRoot: string,
  req: HookDryRunRequest & { iterations?: number },
): Promise<{ ok: true; causalCutSeq: number; profile: LatencyProfileReport }> {
  assertAllowedHookCommand(workspaceRoot, req.command, req.cwd, req.env);
  const iterations = Math.max(1, Math.min(10, req.iterations ?? 3));
  const payload = req.payload ?? { hook_event_name: req.event || "Stop" };
  const profile = await profileHookLatency(req.command, payload, iterations, {
    cwd: req.cwd || workspaceRoot,
    env: req.env,
    timeoutMs: req.timeoutMs ?? 8000,
    pluginRoot: req.pluginRoot,
  });
  const causalCutSeq = stepDebugger.nextCausalCutSeq();
  return { ok: true, causalCutSeq, profile };
}
