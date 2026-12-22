import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { evaluateShellPermission } from "../../../../core-model/src/permission-evaluator.ts";

export const VALID_HOOK_EVENTS = new Set([
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "UserPromptSubmit",
  "Notification",
  "Stop",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "SessionStart",
  "SessionEnd",
  "TeammateIdle",
  "TaskCompleted",
  "ConfigChange",
  "WorktreeCreate",
  "WorktreeRemove",
  "Setup",
  "Elicitation",
  "ElicitationResult",
  "InstructionsLoaded",
]);

const GATING_MOD_EVENTS = new Set([
  "tool.call",
  "agent.spawn",
  "permission.request",
  "bash.run",
  "file.write",
]);

const RUNNER_EXECUTABLES = new Set([
  "bun",
  "bun.exe",
  "node",
  "node.exe",
  "python",
  "python3",
  "python.exe",
  "bash",
  "sh",
  "pwsh",
  "powershell",
  "tsx",
  "deno",
]);

export interface AuditFinding {
  severity: "error" | "warning" | "info";
  code: string;
  file: string;
  location: string;
  message: string;
}

export interface AuditedHookCommand {
  event: string;
  matcher: string | null;
  type: string;
  command: string;
  scriptPath: string | null;
  scriptExists: boolean | null;
  matcherValid: boolean;
}

export interface AuditedConfigFile {
  source: "settings" | "plugin";
  pluginName: string | null;
  filePath: string;
  validJson: boolean;
  hookCount: number;
  moduleCount: number;
  hooks: AuditedHookCommand[];
}

export interface ModHookRegistration {
  event: string;
  requiresCatch: boolean;
  hasCatch: boolean;
  line: number;
}

export interface AuditedModInfo {
  pluginName: string;
  filePath: string;
  exists: boolean;
  exportsRegisterOn: boolean;
  hooks: ModHookRegistration[];
  registeredCommands: string[];
  registeredTools: string[];
  allGatingHooksProtected: boolean;
  issues: string[];
}

export interface HookAuditReport {
  targetDir: string;
  auditedAt: string;
  filesScanned: number;
  totalHooks: number;
  totalMods: number;
  healthy: boolean;
  summary: {
    errors: number;
    warnings: number;
    info: number;
  };
  configs: AuditedConfigFile[];
  mods: AuditedModInfo[];
  findings: AuditFinding[];
}

export interface DryRunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  pluginRoot?: string;
}

export interface DryRunTrace {
  command: string;
  argv: string[];
  cwd: string;
  exitCode: number | null;
  timedOut: boolean;
  latencyMs: number;
  outcome: "allow" | "block" | "error";
  decision: "allow" | "block" | "error";
  reason: string | null;
  additionalContext: string | null;
  parsedOutput: Record<string, unknown> | null;
  stdout: string;
  stderr: string;
  payloadBytes: number;
  executedAt: string;
}

export interface LatencyProfileReport {
  command: string;
  iterations: number;
  minMs: number;
  maxMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  consistentOutcome: boolean;
  outcomes: Record<string, number>;
  traces: DryRunTrace[];
}

function normalizePosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function round(val: number, decimals = 2): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

export function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function analyzeMatcherRegex(
  matcher: string,
  file: string,
  location: string,
  findings: AuditFinding[],
): boolean {
  let valid = true;
  try {
    // Validate matcher compiles as JavaScript/ECMA RegExp
    new RegExp(matcher);
  } catch (err) {
    valid = false;
    findings.push({
      severity: "error",
      code: "INVALID_MATCHER_REGEX",
      file,
      location,
      message: `Invalid regex matcher "${matcher}": ${err instanceof Error ? err.message : String(err)}`,
    });
    return false;
  }

  // Detect double-escaped \\b that matches literal backslash+b instead of word boundary
  if (/(?:^|[^\\])\\\\b/.test(matcher)) {
    findings.push({
      severity: "warning",
      code: "DOUBLE_ESCAPED_WORD_BOUNDARY",
      file,
      location,
      message: `Matcher "${matcher}" contains double-escaped \\\\b which matches literal "\\b" instead of a word boundary.`,
    });
  }

  // Detect broken \b anchors adjacent to non-word punctuation (e.g. \b-, -\b, \b/, :\b, .\b)
  if (/(?:^|[^\\])\\b[-/:.@!~]/.test(matcher) || /[-/:.@!~]\\b/.test(matcher)) {
    findings.push({
      severity: "warning",
      code: "BROKEN_WORD_BOUNDARY_ANCHOR",
      file,
      location,
      message: `Matcher "${matcher}" places \\b word-boundary anchor adjacent to non-word punctuation; boundary may never match as intended.`,
    });
  }

  // Detect empty alternation branches that unintentionally match everything
  if (matcher.startsWith("|") || matcher.endsWith("|") || matcher.includes("||")) {
    findings.push({
      severity: "warning",
      code: "EMPTY_REGEX_ALTERNATION",
      file,
      location,
      message: `Matcher "${matcher}" contains an empty alternation branch ("|"), which matches every event unconditionally.`,
    });
  }

  return valid;
}

function resolveHookScriptPath(
  commandStr: string,
  argsArr: string[] | undefined,
  baseDir: string,
  pluginRoot: string | null,
): { scriptPath: string | null; scriptExists: boolean | null; unquotedPluginRoot: boolean } {
  const unquotedPluginRoot =
    !argsArr &&
    /\$\{CLAUDE_PLUGIN_ROOT\}/.test(commandStr) &&
    !/(?:"[^"]*\$\{CLAUDE_PLUGIN_ROOT\}[^"]*"|'[^']*\$\{CLAUDE_PLUGIN_ROOT\}[^']*')/.test(commandStr);

  const expand = (token: string): string =>
    pluginRoot ? token.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, pluginRoot) : token;

  const tokens = argsArr
    ? [expand(commandStr), ...argsArr.map(expand)]
    : tokenizeCommand(expand(commandStr));

  if (tokens.length === 0) {
    return { scriptPath: null, scriptExists: null, unquotedPluginRoot };
  }

  const exe = tokens[0]!.toLowerCase().replace(/^.*[\\/]/, "");
  let candidateToken: string | null = null;

  if (RUNNER_EXECUTABLES.has(exe)) {
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.startsWith("-")) {
        // Skip inline eval flags like `bun -e "..."` or `node -e "..."`
        if (tok === "-e" || tok === "--eval" || tok === "-c") {
          return { scriptPath: null, scriptExists: null, unquotedPluginRoot };
        }
        continue;
      }
      if (tok === "run" && exe.startsWith("bun")) {
        continue;
      }
      candidateToken = tok;
      break;
    }
  } else if (/[\\/].+\.(?:mjs|cjs|js|ts|py|sh|ps1|cmd|bat)$/i.test(tokens[0]!)) {
    candidateToken = tokens[0]!;
  }

  if (!candidateToken) {
    return { scriptPath: null, scriptExists: null, unquotedPluginRoot };
  }

  const resolved = isAbsolute(candidateToken)
    ? resolve(candidateToken)
    : resolve(baseDir, candidateToken);

  return {
    scriptPath: normalizePosix(resolved),
    scriptExists: existsSync(resolved),
    unquotedPluginRoot,
  };
}

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === "\n") line += 1;
  }
  return line;
}

function findMatchingParen(source: string, openIndex: number): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inTemplate) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === "`") {
        inTemplate = false;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "`") {
      inTemplate = true;
      continue;
    }

    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function analyzeModFile(pluginName: string, modFilePath: string): AuditedModInfo {
  const normalizedPath = normalizePosix(modFilePath);
  if (!existsSync(modFilePath)) {
    return {
      pluginName,
      filePath: normalizedPath,
      exists: false,
      exportsRegisterOn: false,
      hooks: [],
      registeredCommands: [],
      registeredTools: [],
      allGatingHooksProtected: false,
      issues: [`Mod file does not exist on disk: ${normalizedPath}`],
    };
  }

  const source = readFileSync(modFilePath, "utf8");
  const exportsRegisterOn =
    /export\s+(?:async\s+)?function\s+register\s*\(\s*on\b/.test(source) ||
    /export\s+const\s+register\s*=\s*(?:async\s*)?\(\s*on\b/.test(source);

  const hooks: ModHookRegistration[] = [];
  const onCallRe = /\bon\s*\(\s*(['"])([a-zA-Z0-9._-]+)\1/g;
  let match: RegExpExecArray | null;

  while ((match = onCallRe.exec(source)) !== null) {
    const event = match[2]!;
    const openParen = source.indexOf("(", match.index);
    if (openParen === -1) continue;
    const closeParen = findMatchingParen(source, openParen);
    let hasCatch = false;
    if (closeParen !== -1) {
      const trailing = source.slice(closeParen + 1, closeParen + 40);
      hasCatch = /^\s*\.catch\s*\(/.test(trailing);
    }
    hooks.push({
      event,
      requiresCatch: GATING_MOD_EVENTS.has(event),
      hasCatch,
      line: lineNumberAt(source, match.index),
    });
  }

  const registeredCommands: string[] = [];
  const cmdRe = /\$\.command\.register\s*\(\s*\{[\s\S]*?name\s*:\s*['"]([^'"]+)['"]/g;
  while ((match = cmdRe.exec(source)) !== null) {
    registeredCommands.push(match[1]!);
  }

  const registeredTools: string[] = [];
  const toolRe = /\$\.tool\.register\s*\(\s*\{[\s\S]*?name\s*:\s*['"]([^'"]+)['"]/g;
  while ((match = toolRe.exec(source)) !== null) {
    registeredTools.push(match[1]!);
  }

  const issues: string[] = [];
  if (!exportsRegisterOn) {
    issues.push("Missing canonical `export function register(on, ...)` export.");
  }

  const unprotectedGating = hooks.filter((h) => h.requiresCatch && !h.hasCatch);
  for (const h of unprotectedGating) {
    issues.push(`Gating hook on('${h.event}') at line ${h.line} is missing a fail-closed .catch(...) handler.`);
  }

  return {
    pluginName,
    filePath: normalizedPath,
    exists: true,
    exportsRegisterOn,
    hooks,
    registeredCommands,
    registeredTools,
    allGatingHooksProtected: unprotectedGating.length === 0,
    issues,
  };
}

function auditSingleHookConfig(
  source: "settings" | "plugin",
  pluginName: string | null,
  filePath: string,
  workspaceRoot: string,
  pluginRoot: string | null,
  findings: AuditFinding[],
  mods: AuditedModInfo[],
): AuditedConfigFile {
  const normFile = normalizePosix(filePath);
  const record: AuditedConfigFile = {
    source,
    pluginName,
    filePath: normFile,
    validJson: true,
    hookCount: 0,
    moduleCount: 0,
    hooks: [],
  };

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  } catch (err) {
    record.validJson = false;
    findings.push({
      severity: "error",
      code: "INVALID_JSON",
      file: normFile,
      location: "root",
      message: `Failed to parse JSON: ${err instanceof Error ? err.message : String(err)}`,
    });
    return record;
  }

  // Audit Mod modules array (in plugins/*/hooks/hooks.json)
  if (Array.isArray(parsed.modules)) {
    record.moduleCount = parsed.modules.length;
    for (const modEntry of parsed.modules) {
      if (typeof modEntry !== "string") continue;
      const resolvedMod = resolve(dirname(filePath), modEntry);
      const modInfo = analyzeModFile(pluginName || "workspace", resolvedMod);
      mods.push(modInfo);

      if (!modInfo.exists) {
        findings.push({
          severity: "error",
          code: "MISSING_MOD_FILE",
          file: normFile,
          location: `modules[${modEntry}]`,
          message: `Referenced Mod file does not exist: ${modInfo.filePath}`,
        });
      } else {
        if (!modInfo.exportsRegisterOn) {
          findings.push({
            severity: "error",
            code: "INVALID_MOD_EXPORT",
            file: modInfo.filePath,
            location: "register",
            message: `Mod "${modInfo.filePath}" does not export register(on).`,
          });
        }
        for (const h of modInfo.hooks.filter((x) => x.requiresCatch && !x.hasCatch)) {
          findings.push({
            severity: "error",
            code: "MOD_MISSING_CATCH_HANDLER",
            file: modInfo.filePath,
            location: `line:${h.line}`,
            message: `Gating Mod hook on('${h.event}') lacks a fail-closed .catch(...) handler.`,
          });
        }
      }
    }
  }

  const hooksMap = parsed.hooks;
  if (hooksMap && typeof hooksMap === "object" && !Array.isArray(hooksMap)) {
    for (const [eventName, matchGroups] of Object.entries(hooksMap as Record<string, unknown>)) {
      if (!VALID_HOOK_EVENTS.has(eventName)) {
        findings.push({
          severity: "error",
          code: "UNKNOWN_HOOK_EVENT",
          file: normFile,
          location: `hooks.${eventName}`,
          message: `Unknown Claude Code hook event "${eventName}".`,
        });
      }

      if (!Array.isArray(matchGroups)) {
        findings.push({
          severity: "error",
          code: "INVALID_HOOK_GROUP",
          file: normFile,
          location: `hooks.${eventName}`,
          message: `hooks.${eventName} must be an array of matcher groups.`,
        });
        continue;
      }

      matchGroups.forEach((group, groupIdx) => {
        if (!group || typeof group !== "object") return;
        const g = group as Record<string, unknown>;
        const matcher = typeof g.matcher === "string" ? g.matcher : null;
        let matcherValid = true;
        if (matcher !== null && matcher.length > 0) {
          matcherValid = analyzeMatcherRegex(
            matcher,
            normFile,
            `hooks.${eventName}[${groupIdx}].matcher`,
            findings,
          );
        }

        const innerHooks = Array.isArray(g.hooks) ? g.hooks : [];
        innerHooks.forEach((hookDef, hookIdx) => {
          if (!hookDef || typeof hookDef !== "object") return;
          const hd = hookDef as Record<string, unknown>;
          const hookType = typeof hd.type === "string" ? hd.type : "unknown";
          const command = typeof hd.command === "string" ? hd.command : "";
          const argsArr = Array.isArray(hd.args) ? hd.args.map(String) : undefined;
          const loc = `hooks.${eventName}[${groupIdx}].hooks[${hookIdx}]`;

          record.hookCount += 1;

          if (hookType === "command") {
            const permissionCommand = argsArr ? [command, ...argsArr].join(" ") : command;
            if (permissionCommand) {
              const permission = evaluateShellPermission(permissionCommand, [], {
                tool: "Bash",
                cwd: workspaceRoot,
                mountTable: [{ root: workspaceRoot, verdict: "ask" }],
              });
              if (permission.verdict === "deny") {
                findings.push({
                  severity: "error",
                  code: "UNSAFE_HOOK_COMMAND",
                  file: normFile,
                  location: loc,
                  message: `Hook command blocked by permission evaluator: ${permission.reason}`,
                });
              } else if (
                permission.blockedBy === "metacharacter" ||
                permission.blockedBy === "fail_closed" ||
                permission.segments.length > 1
              ) {
                findings.push({
                  severity: "warning",
                  code: "UNSAFE_SHELL_SYNTAX",
                  file: normFile,
                  location: loc,
                  message: `Hook command uses shell chaining/metacharacter syntax rejected by parser-aware permissions: "${permissionCommand}".`,
                });
              }
            }

            const { scriptPath, scriptExists, unquotedPluginRoot } = resolveHookScriptPath(
              command,
              argsArr,
              source === "plugin" && pluginRoot ? pluginRoot : workspaceRoot,
              pluginRoot,
            );

            if (unquotedPluginRoot) {
              findings.push({
                severity: "warning",
                code: "UNQUOTED_PLUGIN_ROOT",
                file: normFile,
                location: loc,
                message: `Shell command uses unquoted \${CLAUDE_PLUGIN_ROOT}: "${command}". Wrap in double quotes or use exec args form.`,
              });
            }

            if (scriptPath && scriptExists === false) {
              findings.push({
                severity: "error",
                code: "MISSING_HOOK_SCRIPT",
                file: normFile,
                location: loc,
                message: `Referenced hook script does not exist on disk: ${scriptPath}`,
              });
            }

            record.hooks.push({
              event: eventName,
              matcher,
              type: hookType,
              command: argsArr ? `${command} ${argsArr.join(" ")}` : command,
              scriptPath,
              scriptExists,
              matcherValid,
            });
          } else {
            record.hooks.push({
              event: eventName,
              matcher,
              type: hookType,
              command,
              scriptPath: null,
              scriptExists: null,
              matcherValid,
            });
          }
        });
      });
    }
  }

  return record;
}

export function auditHooksConfig(targetDir: string): HookAuditReport {
  const root = resolve(targetDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Target directory does not exist: ${root}`);
  }

  const findings: AuditFinding[] = [];
  const configs: AuditedConfigFile[] = [];
  const mods: AuditedModInfo[] = [];

  // 1. Audit .claude/settings.json
  const settingsPath = join(root, ".claude", "settings.json");
  if (existsSync(settingsPath)) {
    configs.push(
      auditSingleHookConfig("settings", null, settingsPath, root, null, findings, mods),
    );
  }

  // 2. Audit plugins/*/hooks/hooks.json (and standalone plugins/*/hooks/register.js)
  const pluginsDir = join(root, "plugins");
  if (existsSync(pluginsDir) && statSync(pluginsDir).isDirectory()) {
    const pluginEntries = readdirSync(pluginsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of pluginEntries) {
      const pluginRoot = join(pluginsDir, entry.name);
      const hooksJsonPath = join(pluginRoot, "hooks", "hooks.json");
      if (existsSync(hooksJsonPath)) {
        configs.push(
          auditSingleHookConfig(
            "plugin",
            entry.name,
            hooksJsonPath,
            root,
            pluginRoot,
            findings,
            mods,
          ),
        );
      } else {
        // Check if register.js exists without hooks.json referencing it
        const orphanRegister = join(pluginRoot, "hooks", "register.js");
        if (existsSync(orphanRegister)) {
          const modInfo = analyzeModFile(entry.name, orphanRegister);
          mods.push(modInfo);
          findings.push({
            severity: "warning",
            code: "UNREGISTERED_MOD",
            file: modInfo.filePath,
            location: "hooks/hooks.json",
            message: `Found ${modInfo.filePath} without hooks/hooks.json listing it under "modules".`,
          });
        }
      }
    }
  }

  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  const info = findings.filter((f) => f.severity === "info").length;

  return {
    targetDir: normalizePosix(root),
    auditedAt: new Date().toISOString(),
    filesScanned: configs.length,
    totalHooks: configs.reduce((acc, c) => acc + c.hookCount, 0),
    totalMods: mods.length,
    healthy: errors === 0,
    summary: { errors, warnings, info },
    configs,
    mods,
    findings,
  };
}

export function listMods(targetDir: string): {
  targetDir: string;
  count: number;
  allHealthy: boolean;
  mods: AuditedModInfo[];
} {
  const report = auditHooksConfig(targetDir);
  return {
    targetDir: report.targetDir,
    count: report.mods.length,
    allHealthy: report.mods.every((m) => m.exists && m.exportsRegisterOn && m.allGatingHooksProtected),
    mods: report.mods,
  };
}

export async function dryRunHook(
  command: string | string[],
  samplePayloadJson: string | Record<string, unknown> = {},
  options: DryRunOptions = {},
): Promise<DryRunTrace> {
  const cwd = resolve(options.cwd || process.cwd());
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
      ? Math.max(100, Math.min(60_000, options.timeoutMs))
      : 15_000;

  const expand = (s: string): string =>
    options.pluginRoot ? s.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, resolve(options.pluginRoot)) : s;

  const argv = Array.isArray(command)
    ? command.map((tok) => expand(String(tok)))
    : tokenizeCommand(expand(String(command || "")));

  if (argv.length === 0) {
    throw new Error("Hook command must not be empty");
  }

  const permissionCommand = Array.isArray(command)
    ? argv.map((token) => `"${token.replace(/(["\\])/g, "\\$1")}"`).join(" ")
    : expand(String(command || ""));
  const permission = evaluateShellPermission(permissionCommand, [], {
    tool: "Bash",
    cwd,
    mountTable: [{ root: cwd, verdict: "ask" }],
  });
  if (
    permission.verdict === "deny" ||
    permission.blockedBy === "metacharacter" ||
    permission.blockedBy === "fail_closed" ||
    permission.segments.length > 1
  ) {
    throw new Error(`Hook command rejected by permission evaluator: ${permission.reason}`);
  }

  const payloadString =
    typeof samplePayloadJson === "string"
      ? samplePayloadJson
      : JSON.stringify(samplePayloadJson ?? {});
  const payloadBytes = Buffer.byteLength(payloadString, "utf8");
  const executedAt = new Date().toISOString();

  const mergedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) mergedEnv[k] = v;
  }
  if (options.env) {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined) {
        delete mergedEnv[k];
      } else {
        mergedEnv[k] = v;
      }
    }
  }

  const startedAt = performance.now();
  const proc = Bun.spawn(argv, {
    cwd,
    env: mergedEnv,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  proc.stdin.write(payloadString);
  proc.stdin.end();

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  // Drain stdout/stderr concurrently to avoid >64KB pipe deadlock before exit.
  const stdoutPromise = new Response(proc.stdout).text().catch(() => "");
  const stderrPromise = new Response(proc.stderr).text().catch(() => "");

  const exitPromise = proc.exited;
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
        // ignore if already exited
      }
      res("timeout");
    }, timeoutMs);
  });

  const race = await Promise.race([exitPromise, timeoutPromise]);
  if (timer) clearTimeout(timer);

  const exitCode = race === "timeout" ? null : race;
  let stdout = "";
  let stderr = "";
  if (!timedOut) {
    [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
  }
  const latencyMs = round(performance.now() - startedAt, 2);

  let parsedOutput: Record<string, unknown> | null = null;
  const trimmedOut = stdout.trim();
  if (trimmedOut.length > 0) {
    try {
      const json = JSON.parse(trimmedOut);
      if (json && typeof json === "object" && !Array.isArray(json)) {
        parsedOutput = json as Record<string, unknown>;
      }
    } catch {
      // Non-JSON stdout is still preserved in raw `stdout`
    }
  }

  const hookSpecific =
    parsedOutput &&
    typeof parsedOutput.hookSpecificOutput === "object" &&
    parsedOutput.hookSpecificOutput !== null
      ? (parsedOutput.hookSpecificOutput as Record<string, unknown>)
      : null;

  const isJsonBlock =
    parsedOutput?.decision === "block" ||
    parsedOutput?.continue === false ||
    hookSpecific?.permissionDecision === "deny";

  let outcome: "allow" | "block" | "error";
  if (timedOut) {
    outcome = "error";
  } else if (exitCode === 2 || isJsonBlock) {
    outcome = "block";
  } else if (exitCode !== 0) {
    outcome = "error";
  } else {
    outcome = "allow";
  }

  const reason =
    typeof parsedOutput?.reason === "string"
      ? parsedOutput.reason
      : typeof parsedOutput?.stopReason === "string"
        ? parsedOutput.stopReason
        : typeof hookSpecific?.permissionDecisionReason === "string"
          ? hookSpecific.permissionDecisionReason
          : outcome === "block" && stderr.trim().length > 0
            ? stderr.trim()
            : null;

  const additionalContext =
    typeof parsedOutput?.additionalContext === "string"
      ? parsedOutput.additionalContext
      : typeof hookSpecific?.additionalContext === "string"
        ? hookSpecific.additionalContext
        : null;

  return {
    command: Array.isArray(command) ? command.join(" ") : command,
    argv,
    cwd: normalizePosix(cwd),
    exitCode,
    timedOut,
    latencyMs,
    outcome,
    decision: outcome,
    reason,
    additionalContext,
    parsedOutput,
    stdout,
    stderr,
    payloadBytes,
    executedAt,
  };
}

export async function profileHookLatency(
  command: string | string[],
  samplePayloadJson: string | Record<string, unknown> = {},
  iterations = 3,
  options: DryRunOptions = {},
): Promise<LatencyProfileReport> {
  const count = Math.max(1, Math.min(20, Math.floor(Number(iterations) || 3)));
  const traces: DryRunTrace[] = [];

  for (let i = 0; i < count; i++) {
    traces.push(await dryRunHook(command, samplePayloadJson, options));
  }

  const latencies = traces.map((t) => t.latencyMs).sort((a, b) => a - b);
  const sum = latencies.reduce((acc, n) => acc + n, 0);
  const percentile = (p: number): number => {
    const idx = Math.min(latencies.length - 1, Math.max(0, Math.ceil((p / 100) * latencies.length) - 1));
    return latencies[idx]!;
  };

  const outcomes: Record<string, number> = {};
  for (const t of traces) {
    outcomes[t.outcome] = (outcomes[t.outcome] ?? 0) + 1;
  }

  return {
    command: Array.isArray(command) ? command.join(" ") : command,
    iterations: count,
    minMs: latencies[0]!,
    maxMs: latencies[latencies.length - 1]!,
    avgMs: round(sum / latencies.length, 2),
    p50Ms: percentile(50),
    p95Ms: percentile(95),
    consistentOutcome: Object.keys(outcomes).length === 1,
    outcomes,
    traces,
  };
}
