#!/usr/bin/env bun
/**
 * Reverse Driver CLI — Drive your open Moore Automaton IDE directly from Claude Code CLI,
 * Codex, Antigravity, OpenCode, or any terminal with identical symmetric semantics (`UI <-> CLI`).
 *
 * Usage:
 *   bun debugger-service/cli.ts status
 *   bun debugger-service/cli.ts preset.load --presetId moore-machine-b
 *   bun debugger-service/cli.ts step --event 0
 *   bun debugger-service/cli.ts freeze
 *   bun debugger-service/cli.ts snapshot --branchName main
 *   bun debugger-service/cli.ts fork --branchName exp-cli
 *   bun debugger-service/cli.ts replay
 *   bun debugger-service/cli.ts combo.run --comboId ralph+cdp+hooks
 *   bun debugger-service/cli.ts sm.import --file my-machine.sm [--dryRun]
 *   bun debugger-service/cli.ts sm.export --automatonId aut-... [--out my-machine.sm] [--raw]
 *   bun debugger-service/cli.ts program plan <file.sm|file.scxml|file.co> [--target auto|claude|codex|antigravity|opencode] [--stealth] [--workspace <dir>]
 *   bun debugger-service/cli.ts program load <file.sm|file.scxml|file.co> [--target auto|claude|codex|antigravity|opencode] [--apply] [--stealth] [--workspace <dir>]
 */
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_SM_BYTES, SM_MEDIA_TYPE } from "./src/sm-filetype.ts";

const baseUrl = process.env.DEBUGGER_BASE_URL || "http://127.0.0.1:4129";
const tokenFile =
  process.env.DEBUGGER_TOKEN_FILE ||
  join(dirname(fileURLToPath(import.meta.url)), "data", "session-token");
let sessionToken = "";
try {
  sessionToken = readFileSync(tokenFile, "utf8").trim();
} catch {}
function authHeaders(headers: Record<string, string> = {}): Record<string, string> {
  return sessionToken ? { ...headers, authorization: `Bearer ${sessionToken}` } : headers;
}

const rawVerb = process.argv[2] || "status";

let verb = rawVerb;
let startArgIndex = 3;
const positionalArgs: string[] = [];

if (rawVerb === "program") {
  const sub = process.argv[3];
  if (sub === "plan" || sub === "load") {
    verb = `program.${sub}`;
    startArgIndex = 4;
  } else {
    console.error("usage: bun debugger-service/cli.ts program <plan|load> <file> [--target auto|claude|codex|antigravity|opencode] [--apply] [--stealth] [--workspace <dir>]");
    process.exit(2);
  }
}

const args: Record<string, unknown> = {};
for (let i = startArgIndex; i < process.argv.length; i++) {
  const tok = process.argv[i]!;
  if (tok.startsWith("--")) {
    const key = tok.slice(2);
    const next = process.argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      args[key] = /^\d+$/.test(next) ? Number(next) : next;
      i++;
    } else {
      args[key] = true;
    }
  } else {
    positionalArgs.push(tok);
  }
}

function usageError(message: string): never {
  console.error(message);
  process.exit(2);
  throw new Error("unreachable");
}

function rejectUnknownArgs(allowed: string[]): void {
  const unknown = Object.keys(args).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    usageError(`Unknown option(s) for ${verb}: ${unknown.map((key) => `--${key}`).join(", ")}`);
  }
}

function readBoundedFile(filePath: string): string {
  let fileSize = 0;
  let isFile = false;
  try {
    const stats = statSync(filePath);
    fileSize = stats.size;
    isFile = stats.isFile();
  } catch (err) {
    usageError(`Cannot read ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isFile) usageError(`${filePath} is not a regular file`);
  if (fileSize > MAX_SM_BYTES) {
    console.error(`invalid: ${filePath}`);
    console.error(`  - ${fileSize} bytes exceeds maximum of ${MAX_SM_BYTES} bytes`);
    process.exit(1);
  }
  return readFileSync(filePath, "utf8");
}

async function runSmImport(): Promise<void> {
  rejectUnknownArgs(["file", "sm", "dryRun"]);
  const dryRun = args.dryRun === true;
  let sm = "";
  if (typeof args.file === "string") {
    if (typeof args.sm === "string") usageError("Provide only one of --file or --sm for sm.import");
    sm = readBoundedFile(args.file);
  } else if (typeof args.sm === "string") {
    sm = args.sm;
  } else {
    usageError("usage: bun debugger-service/cli.ts sm.import --file <path.sm> [--dryRun]");
  }
  const res = await fetch(`${baseUrl}/api/automaton/import-sm`, {
    method: "POST",
    headers: authHeaders({ "content-type": dryRun ? "application/json" : SM_MEDIA_TYPE }),
    body: dryRun ? JSON.stringify({ sm, dryRun: true }) : sm,
  });
  const data = await res.json();
  console.log(JSON.stringify(data, null, 2));
  if (!res.ok || data.ok === false) process.exit(1);
}

async function runSmExport(): Promise<void> {
  rejectUnknownArgs(["automatonId", "out", "raw"]);
  const automatonId = typeof args.automatonId === "string" ? args.automatonId.trim() : "";
  if (!automatonId) {
    usageError(
      "usage: bun debugger-service/cli.ts sm.export --automatonId <id> [--out <path.sm>] [--raw]",
    );
  }
  const raw = args.raw === true;
  const res = await fetch(
    `${baseUrl}/api/automaton/${encodeURIComponent(automatonId)}/export.sm${raw ? "?raw=1" : ""}`,
    { headers: authHeaders() },
  );
  if (raw) {
    const text = await res.text();
    if (!res.ok) {
      let message = text;
      try {
        message = JSON.stringify(JSON.parse(text), null, 2);
      } catch {}
      console.error(message);
      process.exit(1);
    }
    if (typeof args.out === "string") writeFileSync(args.out, text, "utf8");
    console.log(text);
    return;
  }
  const data = await res.json();
  if (res.ok && data.ok !== false && typeof args.out === "string" && typeof data.sm === "string") {
    writeFileSync(args.out, data.sm, "utf8");
  }
  console.log(JSON.stringify(data, null, 2));
  if (!res.ok || data.ok === false) process.exit(1);
}

async function runProgramCommand(mode: "plan" | "load"): Promise<void> {
  const allowed =
    mode === "plan"
      ? ["file", "target", "stealth", "workspace", "format"]
      : ["file", "target", "stealth", "workspace", "format", "apply", "dry-run", "dryRun"];
  rejectUnknownArgs(allowed);
  const fileArg =
    positionalArgs[0] ?? (typeof args.file === "string" ? args.file : "");
  if (!fileArg) {
    usageError(
      `usage: bun debugger-service/cli.ts program ${mode} <file.sm|file.scxml|file.co> [--target auto|claude|codex|antigravity|opencode]${mode === "load" ? " [--apply]" : ""} [--stealth] [--workspace <dir>]`,
    );
  }
  const source = readBoundedFile(fileArg);
  const payload: Record<string, unknown> = {
    source,
    fileHint: path.basename(fileArg),
    format: typeof args.format === "string" ? args.format : "auto",
    target: typeof args.target === "string" ? args.target : "auto",
  };
  if (args.stealth === true) payload.stealth = true;
  if (typeof args.workspace === "string" && args.workspace.trim()) {
    payload.workspaceDir = path.resolve(args.workspace.trim());
  }
  if (mode === "load") {
    payload.apply = args.apply === true;
    if (args["dry-run"] === true || args.dryRun === true) payload.dryRun = true;
    if (payload.apply === true && !payload.workspaceDir) {
      payload.workspaceDir = process.cwd();
    }
  }
  const endpoint = mode === "plan" ? "/api/program/plan" : "/api/program/load";
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: "POST",
    headers: authHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  console.log(JSON.stringify(data, null, 2));
  if (!res.ok || data.ok === false) process.exit(1);
}

if (verb === "sm.import" || verb === "sm.load") {
  await runSmImport();
} else if (verb === "sm.export") {
  await runSmExport();
} else if (verb === "program.plan") {
  await runProgramCommand("plan");
} else if (verb === "program.load") {
  await runProgramCommand("load");
} else {
  const res = await fetch(`${baseUrl}/api/reverse/dispatch`, {
    method: "POST",
    headers: authHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ verb, origin: "cli", args }),
  });
  const data = await res.json();
  console.log(JSON.stringify(data, null, 2));
  if (!res.ok || data.ok === false) process.exit(1);
}
