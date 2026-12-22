#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function readPackageVersion() {
  try {
    const parsed = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    if (typeof parsed.version === "string" && parsed.version.trim().length > 0) return parsed.version.trim();
  } catch {}
  return "unknown";
}

const PACKAGE_VERSION = readPackageVersion();
const baseUrl = (process.env.DEBUGGER_BASE_URL || "http://127.0.0.1:4129").replace(/\/+$/, "");
const tokenFile = process.env.DEBUGGER_TOKEN_FILE || join(dirname(fileURLToPath(import.meta.url)), "..", "data", "session-token");
let sessionToken = "";
try {
  sessionToken = readFileSync(tokenFile, "utf8").trim();
} catch {}
function authHeaders(headers = {}) {
  return sessionToken ? { ...headers, authorization: `Bearer ${sessionToken}` } : headers;
}

const TOOLS = [
  {
    name: "moore_c4_levels",
    description: "List the C4-style Moore Automata hierarchy levels and harness/C4 concept mappings.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "moore_c4_tree",
    description: "Read the C4 hierarchy tree (context -> harness -> session -> automaton -> state).",
    inputSchema: {
      type: "object",
      properties: { nodeId: { type: "string", description: "Optional focus node id" } },
      additionalProperties: false,
    },
  },
  {
    name: "moore_c4_navigate",
    description: "Move up or down one C4 level (1:1), swapping harness and C4 concepts.",
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        direction: { type: "string", enum: ["up", "down"] },
        childId: { type: "string" },
      },
      required: ["nodeId", "direction"],
      additionalProperties: false,
    },
  },
  {
    name: "moore_hook_event",
    description: "Send a harness debug/hook event to the Moore debugger (mapped step or gate).",
    inputSchema: {
      type: "object",
      properties: {
        harnessId: { type: "string" },
        sessionId: { type: "string" },
        event: { type: "string" },
        toolName: { type: "string" },
        toolInput: { type: "object" },
        blocking: { type: "boolean" },
        pause: { type: "boolean" },
        timeoutMs: { type: "number" },
        reason: { type: "string" },
      },
      required: ["harnessId", "event"],
      additionalProperties: true,
    },
  },
  {
    name: "moore_reverse_dispatch",
    description: "Dispatch any Moore reverse-driver verb (cli/mcp/hook origin).",
    inputSchema: {
      type: "object",
      properties: {
        verb: { type: "string" },
        args: { type: "object" },
      },
      required: ["verb"],
      additionalProperties: true,
    },
  },
];

const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"];
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;

function safeFetchTimeoutMs(raw, fallback = 25000, overhead = 3000) {
  const num = Number(raw);
  const base = Number.isFinite(num) && num > 0 ? num : fallback;
  return Math.max(50, Math.min(base, 240000)) + overhead;
}

async function callTool(name, args = {}) {
  if (name === "moore_c4_levels") {
    return fetch(`${baseUrl}/api/c4/levels`, { signal: AbortSignal.timeout(5000) });
  }
  if (name === "moore_c4_tree") {
    const query = args.nodeId ? `?nodeId=${encodeURIComponent(String(args.nodeId))}` : "";
    return fetch(`${baseUrl}/api/c4/tree${query}`, { signal: AbortSignal.timeout(5000) });
  }
  if (name === "moore_c4_navigate") {
    return fetch(`${baseUrl}/api/c4/navigate`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(5000),
    });
  }
  if (name === "moore_hook_event") {
    return fetch(`${baseUrl}/api/harnesses/debug/event`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(safeFetchTimeoutMs(args.timeoutMs)),
    });
  }
  if (name === "moore_reverse_dispatch") {
    return fetch(`${baseUrl}/api/reverse/dispatch`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ verb: args.verb, origin: "mcp", args: args.args ?? {} }),
      signal: AbortSignal.timeout(safeFetchTimeoutMs(args.args?.timeoutMs)),
    });
  }
  throw new Error(`Unknown tool: ${name}`);
}

function writeFrame(payloadObj, mode = "ndjson") {
  const json = JSON.stringify(payloadObj);
  if (mode === "content-length") {
    const body = Buffer.from(json, "utf8");
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
    process.stdout.write(Buffer.concat([header, body]));
  } else {
    process.stdout.write(json + "\n");
  }
}

function respond(id, result, mode = "ndjson") {
  writeFrame({ jsonrpc: "2.0", id, result }, mode);
}

function respondError(id, code, message, mode = "ndjson") {
  writeFrame({ jsonrpc: "2.0", id, error: { code, message } }, mode);
}

async function handleMessage(message, frameMode = "ndjson") {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    respondError(null, -32600, "Invalid Request", frameMode);
    return;
  }
  const hasId = Object.hasOwn(message, "id") && message.id !== undefined;
  const id = message.id;
  const method = String(message.method || "");
  const params = message.params && typeof message.params === "object" && !Array.isArray(message.params) ? message.params : {};
  // Per JSON-RPC 2.0, notifications omit `id` and must never receive a response.
  if (!hasId) return;
  if (method === "notifications/initialized" || method === "notifications/cancelled") return;
  if (method === "initialize") {
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
    respond(id, {
      protocolVersion: negotiated,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "moore-c4", version: PACKAGE_VERSION },
      instructions: "Moore Automata C4 hierarchy + hook/reverse tools. Use /api/c4/navigate for 1:1 up/down level navigation.",
    }, frameMode);
    return;
  }
  if (method === "ping") {
    respond(id, {}, frameMode);
    return;
  }
  if (method === "tools/list") {
    respond(id, { tools: TOOLS }, frameMode);
    return;
  }
  if (method === "tools/call") {
    const name = String(params.name || "");
    const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {};
    try {
      const resp = await callTool(name, args);
      const text = await resp.text();
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {}
      const isError = !resp.ok || parsed?.ok === false;
      respond(id, {
        content: [{ type: "text", text }],
        ...(isError ? { isError: true } : {}),
      }, frameMode);
    } catch (err) {
      respond(id, {
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        isError: true,
      }, frameMode);
    }
    return;
  }
  respondError(id, -32601, `Method not found: ${method}`, frameMode);
}

let rawBuffer = Buffer.alloc(0);
let discardingBytes = 0;
let discardingLine = false;
let requestChain = Promise.resolve();

function enqueueMessage(message, frameMode) {
  requestChain = requestChain
    .then(() => handleMessage(message, frameMode))
    .catch((err) => {
      if (message && Object.hasOwn(message, "id") && message.id !== undefined) {
        respondError(message.id, -32603, err instanceof Error ? err.message : String(err), frameMode);
      }
    });
}

function enqueueRawJson(text, frameMode) {
  const trimmed = text.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    requestChain = requestChain.then(() => respondError(null, -32700, "Parse error", frameMode));
    return;
  }
  enqueueMessage(message, frameMode);
}

function drainBuffer(flushTail = false) {
  while (rawBuffer.length > 0) {
    if (discardingBytes > 0) {
      const drop = Math.min(discardingBytes, rawBuffer.length);
      discardingBytes -= drop;
      rawBuffer = rawBuffer.subarray(drop);
      continue;
    }
    if (discardingLine) {
      const nl = rawBuffer.indexOf(0x0a);
      if (nl === -1) {
        rawBuffer = Buffer.alloc(0);
        break;
      }
      rawBuffer = rawBuffer.subarray(nl + 1);
      discardingLine = false;
      continue;
    }

    // Strip leading CRLF/whitespace only between frames
    let leading = 0;
    while (
      leading < rawBuffer.length &&
      (rawBuffer[leading] === 0x0d || rawBuffer[leading] === 0x0a || rawBuffer[leading] === 0x20 || rawBuffer[leading] === 0x09)
    ) {
      leading++;
    }
    if (leading > 0) rawBuffer = rawBuffer.subarray(leading);
    if (rawBuffer.length === 0) break;

    const firstByte = rawBuffer[0];
    if (firstByte !== 0x7b && firstByte !== 0x5b) {
      // Header-framed mode (supports Content-Length on any header line)
      let headerEnd = rawBuffer.indexOf("\r\n\r\n");
      let sepLen = 4;
      const lfHeaderEnd = rawBuffer.indexOf("\n\n");
      if (headerEnd === -1 || (lfHeaderEnd !== -1 && lfHeaderEnd < headerEnd)) {
        headerEnd = lfHeaderEnd;
        sepLen = 2;
      }
      if (headerEnd === -1) {
        // Fallback: invalid single NDJSON line or oversized unterminated header
        const nlIdx = rawBuffer.indexOf(0x0a);
        const crlfIdx = rawBuffer.indexOf("\r\n");
        if (rawBuffer.length > MAX_HEADER_BYTES) {
          rawBuffer = Buffer.alloc(0);
          discardingLine = true;
          requestChain = requestChain.then(() => respondError(null, -32700, "Frame header exceeds maximum size", "content-length"));
          break;
        }
        if (nlIdx !== -1) {
          // If the line does not look like an HTTP/MCP header (no ":"), treat as bad NDJSON line
          const firstLine = rawBuffer.subarray(0, crlfIdx !== -1 && crlfIdx < nlIdx ? crlfIdx : nlIdx).toString("ascii");
          if (!/^[A-Za-z][A-Za-z0-9-]*\s*:/.test(firstLine)) {
            rawBuffer = rawBuffer.subarray(nlIdx + 1);
            enqueueRawJson(firstLine, "ndjson");
            continue;
          }
        } else if (flushTail) {
          const tail = rawBuffer.toString("utf8");
          rawBuffer = Buffer.alloc(0);
          enqueueRawJson(tail, "ndjson");
        }
        break;
      }
      if (headerEnd > MAX_HEADER_BYTES) {
        rawBuffer = rawBuffer.subarray(headerEnd + sepLen);
        requestChain = requestChain.then(() => respondError(null, -32700, "Frame header exceeds maximum size", "content-length"));
        continue;
      }
      const headerText = rawBuffer.subarray(0, headerEnd).toString("ascii");
      const clMatch = /(?:^|\r?\n)content-length\s*:\s*(\d+)\s*(?:\r?\n|$)/i.exec(headerText);
      if (!clMatch) {
        rawBuffer = rawBuffer.subarray(headerEnd + sepLen);
        requestChain = requestChain.then(() => respondError(null, -32700, "Missing or invalid Content-Length header", "content-length"));
        continue;
      }
      const contentLength = Number(clMatch[1]);
      if (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > MAX_FRAME_BYTES) {
        const bodyStart = headerEnd + sepLen;
        rawBuffer = rawBuffer.subarray(bodyStart);
        if (Number.isSafeInteger(contentLength) && contentLength > 0) {
          const drop = Math.min(contentLength, rawBuffer.length);
          rawBuffer = rawBuffer.subarray(drop);
          discardingBytes = contentLength - drop;
        }
        requestChain = requestChain.then(() => respondError(null, -32700, "Invalid or oversized Content-Length value", "content-length"));
        continue;
      }
      const frameEnd = headerEnd + sepLen + contentLength;
      if (rawBuffer.length < frameEnd) break;
      const bodyText = rawBuffer.subarray(headerEnd + sepLen, frameEnd).toString("utf8");
      rawBuffer = rawBuffer.subarray(frameEnd);
      enqueueRawJson(bodyText, "content-length");
      continue;
    }

    const nlIdx = rawBuffer.indexOf(0x0a);
    if (nlIdx === -1) {
      if (rawBuffer.length > MAX_FRAME_BYTES) {
        rawBuffer = Buffer.alloc(0);
        discardingLine = true;
        requestChain = requestChain.then(() => respondError(null, -32700, "Frame exceeds maximum size", "ndjson"));
        break;
      }
      if (flushTail) {
        const tail = rawBuffer.toString("utf8");
        rawBuffer = Buffer.alloc(0);
        enqueueRawJson(tail, "ndjson");
      }
      break;
    }
    if (nlIdx > MAX_FRAME_BYTES) {
      rawBuffer = rawBuffer.subarray(nlIdx + 1);
      requestChain = requestChain.then(() => respondError(null, -32700, "Frame exceeds maximum size", "ndjson"));
      continue;
    }
    const line = rawBuffer.subarray(0, nlIdx).toString("utf8");
    rawBuffer = rawBuffer.subarray(nlIdx + 1);
    enqueueRawJson(line, "ndjson");
  }
}

process.stdin.on("data", (chunk) => {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
  rawBuffer = Buffer.concat([rawBuffer, buf]);
  drainBuffer(false);
});
process.stdin.on("end", () => {
  drainBuffer(true);
  void requestChain;
});
