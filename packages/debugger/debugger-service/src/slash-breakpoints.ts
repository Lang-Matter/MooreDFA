import type { BreakpointAction, BreakpointRule, ClaudeStepDebugger } from "./claude-step-debugger.ts";

export interface SlashBreakpointContext {
  stepDebugger: ClaudeStepDebugger;
}

export interface ParsedSlashBreakpointCommand {
  name: string;
  kind: "add" | "list" | "status" | "clear" | "help";
  toolPattern?: string;
  action?: BreakpointAction;
  reason?: string;
  mutatedInput?: Record<string, unknown>;
}

export interface SlashBreakpointCommandResult {
  handled: boolean;
  command: string;
  kind: ParsedSlashBreakpointCommand["kind"] | "ignored";
  message?: string;
  rule?: BreakpointRule;
  rules?: BreakpointRule[];
  removed?: number;
}

const SLASH_COMMAND_RE = /(?:^|\s)(\/(?:breakpoints?|break|bp)(?:\s+[^\r\n]*)?)/gi;

const ACTION_WORDS: Record<string, BreakpointAction> = {
  pause: "pause",
  break: "pause",
  stop: "pause",
  deny: "deny",
  block: "deny",
  allow: "allow",
  continue: "allow",
  mutate: "mutate",
};

export function extractSlashBreakpointCommands(text: string): string[] {
  const commands: string[] = [];
  const source = String(text ?? "");
  for (const match of source.matchAll(SLASH_COMMAND_RE)) {
    const command = match[1]?.trim();
    if (command) commands.push(command);
  }
  return commands;
}

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of input.matchAll(re)) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens.filter((token) => token.length > 0);
}

function patternFromToken(token: string): string {
  if (!token || token === "*" || token.toLowerCase() === "all" || token.toLowerCase() === "any") {
    return ".*";
  }
  const trimmed = token.trim();
  if (/^[A-Za-z0-9_:-]+$/.test(trimmed)) {
    return `^${trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
  }
  return trimmed;
}

function maybeJsonObject(token: string | undefined): Record<string, unknown> | undefined {
  if (!token || !token.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(token);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseSlashBreakpointCommand(raw: string): ParsedSlashBreakpointCommand {
  const trimmed = String(raw ?? "").trim();
  const match = /^\/(breakpoints?|break|bp)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) throw new Error(`Not a slash breakpoint command: ${trimmed || "(empty)"}`);
  const name = match[1]!.toLowerCase();
  const rest = (match[2] ?? "").trim();
  if (!rest) {
    return {
      name,
      kind: "add",
      toolPattern: ".*",
      action: "pause",
      reason: "Slash breakpoint before next tool call",
    };
  }

  const jsonMatch = /\{[^{}]*\}/.exec(rest);
  const mutatedInput = jsonMatch ? maybeJsonObject(jsonMatch[0]) : undefined;
  const restForTokens = jsonMatch
    ? (rest.slice(0, jsonMatch.index) + rest.slice(jsonMatch.index + jsonMatch[0].length)).trim()
    : rest;
  const tokens = tokenize(restForTokens);
  const first = (tokens[0] ?? "").toLowerCase();
  if (first === "help" || first === "?") return { name, kind: "help" };
  if (first === "list" || first === "ls") return { name, kind: "list" };
  if (first === "status" || first === "show") return { name, kind: "status" };
  if (first === "clear" || first === "off" || first === "reset" || first === "remove" || first === "rm" || first === "delete") {
    return { name, kind: "clear", reason: tokens.slice(1).join(" ") || undefined };
  }

  let action: BreakpointAction = "pause";
  let patternToken = "";
  let reasonTokens: string[] = [];
  if (ACTION_WORDS[first]) {
    action = ACTION_WORDS[first]!;
    patternToken = tokens[1] ?? ".*";
    reasonTokens = tokens.slice(2);
  } else {
    patternToken = tokens[0] ?? ".*";
    const second = (tokens[1] ?? "").toLowerCase();
    if (ACTION_WORDS[second]) {
      action = ACTION_WORDS[second]!;
      reasonTokens = tokens.slice(2);
    } else {
      reasonTokens = tokens.slice(1);
    }
  }

  const reason = reasonTokens.join(" ") || `Slash breakpoint on ${patternToken}`;
  const toolPattern = patternFromToken(patternToken);
  new RegExp(toolPattern);
  return {
    name,
    kind: "add",
    toolPattern,
    action,
    reason,
    mutatedInput,
  };
}

export function handleSlashBreakpointCommand(
  ctx: SlashBreakpointContext,
  rawCommand: string,
  origin = "slash",
): SlashBreakpointCommandResult {
  let parsed: ParsedSlashBreakpointCommand;
  try {
    parsed = parseSlashBreakpointCommand(rawCommand);
  } catch (err) {
    return {
      handled: false,
      command: rawCommand,
      kind: "ignored",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  if (parsed.kind === "add" && parsed.action === "mutate" && origin === "slash") {
    return {
      handled: false,
      command: rawCommand,
      kind: "ignored",
      message:
        'Breakpoint action "mutate" is rejected from slash origin; create it via authenticated UI/API rule creation with interactive confirmation.',
      rules: ctx.stepDebugger.listRules(),
    };
  }

  if (parsed.kind === "help") {
    return {
      handled: true,
      command: rawCommand,
      kind: "help",
      message: "Usage: /breakpoint [pause|deny|allow|mutate] [ToolPattern|all] [reason] [{\"input\":\"json\"}] | /breakpoint list | /breakpoint clear",
      rules: ctx.stepDebugger.listRules(),
    };
  }

  if (parsed.kind === "list" || parsed.kind === "status") {
    return {
      handled: true,
      command: rawCommand,
      kind: parsed.kind,
      rules: ctx.stepDebugger.listRules(),
    };
  }

  if (parsed.kind === "clear") {
    const removed = ctx.stepDebugger.clearRules("slash");
    return {
      handled: true,
      command: rawCommand,
      kind: "clear",
      removed,
      message:
        removed > 0
          ? `Cleared ${removed} slash breakpoint${removed === 1 ? "" : "s"}`
          : "No slash breakpoints to clear",
      rules: ctx.stepDebugger.listRules(),
    };
  }

  try {
    const rule = ctx.stepDebugger.addRule({
      toolPattern: parsed.toolPattern ?? ".*",
      action: parsed.action ?? "pause",
      reason: parsed.reason ?? `Slash breakpoint added via ${origin}`,
      mutatedInput: parsed.mutatedInput,
      source: "slash",
    });
    return {
      handled: true,
      command: rawCommand,
      kind: "add",
      rule,
      rules: ctx.stepDebugger.listRules(),
      message: `Breakpoint ${rule.ruleId} (${rule.action}) on ${rule.toolPattern}: ${rule.reason}`,
    };
  } catch (err) {
    return {
      handled: false,
      command: rawCommand,
      kind: "ignored",
      message: err instanceof Error ? err.message : String(err),
      rules: ctx.stepDebugger.listRules(),
    };
  }
}

export function handleSlashBreakpointText(
  ctx: SlashBreakpointContext,
  text: string,
  origin = "slash",
): { handled: number; results: SlashBreakpointCommandResult[] } {
  const commands = extractSlashBreakpointCommands(text);
  const results = commands.map((command) => handleSlashBreakpointCommand(ctx, command, origin));
  return { handled: results.filter((result) => result.handled).length, results };
}
