import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  auditHooksConfig,
  dryRunHook,
  listMods,
  profileHookLatency,
} from "../src/hook-debugger.ts";

function readPluginVersion() {
  const candidates = [
    new URL("../.claude-plugin/plugin.json", import.meta.url),
    new URL("../plugin.json", import.meta.url),
  ];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      if (typeof parsed.version === "string" && parsed.version.trim().length > 0) return parsed.version.trim();
    } catch {}
  }
  return "unknown";
}

const SERVER_INFO = {
  name: "omc-hook-debugger",
  version: readPluginVersion(),
};

const PROTOCOL_VERSION = "2024-11-05";
const workspaceRoot = resolve(process.env.HOOK_DEBUGGER_WORKSPACE_ROOT || process.cwd());

const TOOLS = [
  {
    name: "hook_audit_workspace",
    description:
      "Audit .claude/settings.json and plugins/*/hooks/hooks.json for valid event names, regex/word-boundary matcher health, existing hook scripts, and Mod register.js fail-closed .catch handlers.",
    inputSchema: {
      type: "object",
      properties: {
        targetDir: {
          type: "string",
          description: "Workspace directory to audit (defaults to workspace root)",
        },
      },
    },
  },
  {
    name: "hook_dryrun_event",
    description:
      "Spawn a real hook command subprocess, pipe a JSON event payload to stdin, and return latency (ms), exit code, parsed decision/block reason, additionalContext, stdout, and stderr.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Hook command string to execute" },
        payload: {
          description: "Sample Claude Code hook event JSON object or JSON string to pipe to stdin",
        },
        cwd: { type: "string", description: "Working directory for subprocess (defaults to workspace root)" },
        pluginRoot: { type: "string", description: "Optional ${CLAUDE_PLUGIN_ROOT} expansion path" },
        timeoutMs: { type: "integer", minimum: 100, maximum: 60000, default: 15000 },
      },
      required: ["command"],
    },
  },
  {
    name: "hook_list_mods",
    description:
      "List all Claude Code plugin Mods (register.js) in the target workspace with registered events, commands, tools, and fail-closed .catch coverage.",
    inputSchema: {
      type: "object",
      properties: {
        targetDir: {
          type: "string",
          description: "Workspace directory to scan for plugin Mods (defaults to workspace root)",
        },
      },
    },
  },
  {
    name: "hook_latency_profile",
    description:
      "Execute repeated real subprocess dry-runs of a hook command and return min/max/avg/p50/p95 latency metrics and outcome consistency.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Hook command string to profile" },
        payload: { description: "Sample JSON event payload piped to stdin on each run" },
        iterations: { type: "integer", minimum: 1, maximum: 20, default: 3 },
        cwd: { type: "string", description: "Working directory for subprocess" },
        pluginRoot: { type: "string", description: "Optional ${CLAUDE_PLUGIN_ROOT} expansion path" },
        timeoutMs: { type: "integer", minimum: 100, maximum: 60000, default: 15000 },
      },
      required: ["command"],
    },
  },
];

function resolveDirArg(dirArg) {
  if (typeof dirArg === "string" && dirArg.trim().length > 0) {
    return resolve(workspaceRoot, dirArg.trim());
  }
  return workspaceRoot;
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "hook_audit_workspace": {
      const report = auditHooksConfig(resolveDirArg(args.targetDir));
      return { ok: true, report };
    }
    case "hook_dryrun_event": {
      const trace = await dryRunHook(
        String(args.command || ""),
        args.payload !== undefined ? args.payload : {},
        {
          cwd: resolveDirArg(args.cwd),
          pluginRoot: typeof args.pluginRoot === "string" ? resolveDirArg(args.pluginRoot) : undefined,
          timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : 15000,
        },
      );
      return { ok: true, trace };
    }
    case "hook_list_mods": {
      const mods = listMods(resolveDirArg(args.targetDir));
      return { ok: true, ...mods };
    }
    case "hook_latency_profile": {
      const profile = await profileHookLatency(
        String(args.command || ""),
        args.payload !== undefined ? args.payload : {},
        typeof args.iterations === "number" ? args.iterations : 3,
        {
          cwd: resolveDirArg(args.cwd),
          pluginRoot: typeof args.pluginRoot === "string" ? resolveDirArg(args.pluginRoot) : undefined,
          timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : 15000,
        },
      );
      return { ok: true, profile };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function sendResponse(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;

  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === "initialize") {
      sendResponse({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }

    if (method === "ping") {
      sendResponse({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      sendResponse({
        jsonrpc: "2.0",
        id,
        result: { tools: TOOLS },
      });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      try {
        const payload = await handleToolCall(toolName, toolArgs);
        sendResponse({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          },
        });
      } catch (toolErr) {
        sendResponse({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  ok: false,
                  error: toolErr instanceof Error ? toolErr.message : String(toolErr),
                }),
              },
            ],
          },
        });
      }
      return;
    }

    sendResponse({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${String(method)}` },
    });
  } catch (err) {
    sendResponse({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

let buffer = "";
let queue = Promise.resolve();
process.stdin.setEncoding("utf8");

function enqueueMessage(rawJson) {
  queue = queue.then(async () => {
    try {
      await handleMessage(JSON.parse(rawJson));
    } catch (err) {
      sendResponse({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: `Parse error: ${String(err)}` },
      });
    }
  });
}

process.stdin.on("data", (chunk) => {
  buffer += chunk;

  while (true) {
    if (buffer.startsWith("Content-Length:")) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;
      const header = buffer.slice(0, headerEnd);
      const lenMatch = /Content-Length:\s*(\d+)/i.exec(header);
      if (!lenMatch) {
        buffer = buffer.slice(headerEnd + 4);
        continue;
      }
      const contentLength = Number(lenMatch[1]);
      const bodyStart = headerEnd + 4;
      if (Buffer.byteLength(buffer.slice(bodyStart), "utf8") < contentLength) break;
      const body = buffer.slice(bodyStart, bodyStart + contentLength);
      buffer = buffer.slice(bodyStart + contentLength);
      enqueueMessage(body);
      continue;
    }

    const nlIdx = buffer.indexOf("\n");
    if (nlIdx === -1) break;
    const line = buffer.slice(0, nlIdx).trim();
    buffer = buffer.slice(nlIdx + 1);
    if (!line) continue;
    enqueueMessage(line);
  }
});

process.stdin.on("end", () => {
  queue.finally(() => process.exit(0));
});
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
