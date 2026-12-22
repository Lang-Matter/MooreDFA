#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CdpSnapshotStore,
  cdpCompareStates,
  cdpInspectUrl,
  cdpTraceInteraction,
  exportOverlayHtml,
  resolveDefaultDbPath,
} from "../src/cdp-xray-engine.ts";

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
  name: "omc-cdp-visual-debugger",
  version: readPluginVersion(),
};

const PROTOCOL_VERSION = "2024-11-05";
const UI_RESOURCE_URI = "ui://cdp-visual-debugger/app.html";
const dbPath = resolveDefaultDbPath();

function resolveUiAppPath() {
  const candidates = [];
  if (process.env.CDP_UI_APP_PATH) {
    candidates.push(resolve(process.env.CDP_UI_APP_PATH));
  }
  candidates.push(
    resolve(import.meta.dir, "../../agy-cdp-visual-debugger/ui/app.html"),
    resolve(import.meta.dir, "../ui/debugger-cockpit.html"),
  );
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[candidates.length - 1];
}

const TOOLS = [
  {
    name: "cdp_xray_url",
    description:
      "Inspect any local or remote URL with a real Chrome DevTools Protocol (CDP) session: captures Performance.getMetrics, bounding-box/z-index/overflow/hit-area/contrast X-Ray audit, network timings, console errors, and Desktop (1280x800) + Compact (420x720) PNG screenshots persisted in SQLite WAL.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Target HTTP/HTTPS/file URL to inspect" },
        includeCompact: { type: "boolean", default: true, description: "Also capture Compact 420x720 viewport" },
        includeScreenshots: { type: "boolean", default: true, description: "Include base64 PNG screenshots in response" },
        maxElements: { type: "integer", minimum: 10, maximum: 500, default: 140 },
        timeoutMs: { type: "integer", minimum: 2000, maximum: 60000, default: 20000 },
      },
      required: ["url"],
    },
    _meta: { ui: { resourceUri: UI_RESOURCE_URI } },
  },
  {
    name: "cdp_compare_states",
    description:
      "Visual Time-Travel Diff via real CDP: captures two URLs (or two viewports/themes) and computes exact DOM node delta, LayoutCount delta, JSHeap delta, overflow delta, and per-selector bounding-box layout shifts.",
    inputSchema: {
      type: "object",
      properties: {
        urlA: { type: "string", description: "Baseline URL (State A)" },
        urlB: { type: "string", description: "Comparison URL (State B)" },
        includeScreenshots: { type: "boolean", default: false },
        timeoutMs: { type: "integer", minimum: 2000, maximum: 60000, default: 20000 },
      },
      required: ["urlA", "urlB"],
    },
    _meta: { ui: { resourceUri: UI_RESOURCE_URI } },
  },
  {
    name: "cdp_trace_interaction",
    description:
      "Real DOM Breakpoint & Mutation Trace: installs a live MutationObserver + CDP Performance.getMetrics before/after clicking clickSelector, returning exact mutated DOM nodes, attribute diffs, layout thrash deltas, and before/after CDP screenshots.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Target URL to load" },
        clickSelector: { type: "string", description: "CSS selector of the interactive element to click" },
        settleMs: { type: "integer", minimum: 50, maximum: 5000, default: 220 },
        includeScreenshots: { type: "boolean", default: true },
        timeoutMs: { type: "integer", minimum: 2000, maximum: 60000, default: 20000 },
      },
      required: ["url", "clickSelector"],
    },
    _meta: { ui: { resourceUri: UI_RESOURCE_URI } },
  },
  {
    name: "cdp_list_snapshots",
    description:
      "List persisted CDP X-Ray, comparison, and mutation-trace snapshots from the SQLite WAL time-travel store, or fetch a specific snapshot by ID.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 200, default: 25 },
        kind: { type: "string", enum: ["inspect", "compare", "trace"] },
        snapshotId: { type: "string", description: "Optional snapshot ID to retrieve full payload" },
      },
    },
  },
  {
    name: "cdp_export_overlay_html",
    description:
      "Export a persisted CDP snapshot into a self-contained interactive Visual X-Ray Debugger HTML file with embedded screenshot, bounding-box overlay, z-index slicer, and time-travel scrubber.",
    inputSchema: {
      type: "object",
      properties: {
        snapshotId: { type: "string", description: "Snapshot ID from cdp_xray_url / cdp_list_snapshots" },
        outputPath: { type: "string", description: "Optional filesystem path to write the standalone HTML report" },
        includeHtml: { type: "boolean", default: false, description: "Include full HTML string in JSON response" },
      },
      required: ["snapshotId"],
    },
  },
  {
    name: "reverse_drive_automaton",
    description:
      "Symmetric Reverse Driver: drive the live Moore Automaton IDE (:4129) directly from Claude Code CLI/GUI with identical semantics to UI actions (status, compile, step, rewind, freeze, resume, snapshot, fork, replay, breakpoint.add, breakpoint.toggle, step.pause, step.resolve, preset.load, combo.run).",
    inputSchema: {
      type: "object",
      properties: {
        verb: {
          type: "string",
          enum: [
            "status",
            "compile",
            "step",
            "rewind",
            "freeze",
            "resume",
            "snapshot",
            "fork",
            "replay",
            "breakpoint.add",
            "breakpoint.toggle",
            "step.pause",
            "step.resolve",
            "preset.load",
            "combo.run",
          ],
        },
        args: { type: "object", description: "Verb arguments (e.g. { event: '0' }, { presetId: 'moore-machine-b' })" },
        debuggerBaseUrl: { type: "string", default: "http://127.0.0.1:4129" },
      },
      required: ["verb"],
    },
  },
];

const RESOURCES = [
  {
    uri: UI_RESOURCE_URI,
    name: "CDP Visual X-Ray Debugger App",
    description: "Interactive Antigravity & MCP App UI for CDP X-Ray bounding boxes, z-index layers, performance metrics, and DOM mutation traces.",
    mimeType: "text/html",
  },
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "cdp_xray_url": {
      const snap = await cdpInspectUrl(String(args.url || ""), {
        dbPath,
        includeCompact: args.includeCompact !== false,
        maxElements: typeof args.maxElements === "number" ? args.maxElements : 140,
        timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : 20000,
      });
      const includeShots = args.includeScreenshots !== false;
      const sanitized = includeShots
        ? snap
        : {
            ...snap,
            desktop: { ...snap.desktop, screenshotBase64: `[omitted: ${snap.desktop.screenshotBytes} bytes]` },
            compact: snap.compact
              ? { ...snap.compact, screenshotBase64: `[omitted: ${snap.compact.screenshotBytes} bytes]` }
              : null,
          };
      return { ok: true, snapshot: sanitized };
    }

    case "cdp_compare_states": {
      const report = await cdpCompareStates(String(args.urlA || ""), String(args.urlB || ""), {
        dbPath,
        timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : 20000,
      });
      const includeShots = Boolean(args.includeScreenshots);
      const sanitized = includeShots
        ? report
        : {
            ...report,
            screenshotABase64: `[omitted: ${Buffer.from(report.screenshotABase64, "base64").byteLength} bytes]`,
            screenshotBBase64: `[omitted: ${Buffer.from(report.screenshotBBase64, "base64").byteLength} bytes]`,
          };
      return { ok: true, comparison: sanitized };
    }

    case "cdp_trace_interaction": {
      const trace = await cdpTraceInteraction(String(args.url || ""), String(args.clickSelector || ""), {
        dbPath,
        settleMs: typeof args.settleMs === "number" ? args.settleMs : 220,
        timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : 20000,
      });
      const includeShots = args.includeScreenshots !== false;
      const sanitized = includeShots
        ? trace
        : {
            ...trace,
            beforeScreenshotBase64: `[omitted: ${Buffer.from(trace.beforeScreenshotBase64, "base64").byteLength} bytes]`,
            afterScreenshotBase64: `[omitted: ${Buffer.from(trace.afterScreenshotBase64, "base64").byteLength} bytes]`,
          };
      return { ok: true, trace: sanitized };
    }

    case "cdp_list_snapshots": {
      const store = new CdpSnapshotStore(dbPath);
      try {
        if (typeof args.snapshotId === "string" && args.snapshotId.trim()) {
          const snapshot = store.getSnapshot(args.snapshotId.trim());
          if (!snapshot) {
            throw new Error(`Snapshot not found: ${args.snapshotId}`);
          }
          return { ok: true, snapshot };
        }
        const limit = typeof args.limit === "number" ? args.limit : 25;
        const kind = typeof args.kind === "string" ? args.kind : undefined;
        const snapshots = store.listSnapshots(limit, kind);
        return { ok: true, dbPath, count: snapshots.length, snapshots };
      } finally {
        store.close();
      }
    }

    case "cdp_export_overlay_html": {
      const res = exportOverlayHtml(String(args.snapshotId || ""), {
        dbPath,
        outputPath: typeof args.outputPath === "string" ? args.outputPath : undefined,
      });
      return {
        ok: true,
        snapshotId: res.snapshotId,
        bytes: res.bytes,
        outputPath: res.outputPath || null,
        html: args.includeHtml ? res.html : undefined,
      };
    }

    case "reverse_drive_automaton": {
      const baseUrl = String(args.debuggerBaseUrl || process.env.DEBUGGER_BASE_URL || "http://127.0.0.1:4129");
      let sessionToken = "";
      try {
        const { readFileSync } = await import("node:fs");
        const { dirname, join } = await import("node:path");
        const { fileURLToPath } = await import("node:url");
        const tokenFile =
          process.env.DEBUGGER_TOKEN_FILE ||
          join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "debugger-service", "data", "session-token");
        sessionToken = readFileSync(tokenFile, "utf8").trim();
      } catch {}
      const resp = await fetch(`${baseUrl}/api/reverse/dispatch`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(sessionToken ? { authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify({
          verb: String(args.verb || "status"),
          origin: "mcp",
          args: args.args || {},
        }),
        signal: AbortSignal.timeout(10000),
      });
      const data = await resp.json();
      if (!resp.ok || data.ok === false) {
        throw new Error(data.error || `Reverse driver HTTP ${resp.status}`);
      }
      return data;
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
          capabilities: { tools: {}, resources: {} },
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

    if (method === "resources/list") {
      sendResponse({
        jsonrpc: "2.0",
        id,
        result: { resources: RESOURCES },
      });
      return;
    }

    if (method === "resources/read") {
      const uri = String(params?.uri || "");
      if (uri !== UI_RESOURCE_URI) {
        sendResponse({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown resource URI: ${uri}` },
        });
        return;
      }
      const uiPath = resolveUiAppPath();
      const html = readFileSync(uiPath, "utf8");
      sendResponse({
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: UI_RESOURCE_URI,
              mimeType: "text/html",
              text: html,
            },
          ],
        },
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

const shutdown = () => {
  queue.finally(() => process.exit(0));
};

process.stdin.on("end", shutdown);
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
