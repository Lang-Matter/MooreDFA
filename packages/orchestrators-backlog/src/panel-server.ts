import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { withFileLockSync } from "./file-lock.ts";
import {
  GUI_BRIDGE_SCHEMA_VERSION,
  PANEL_DISCOVERY_FILENAME,
  PANEL_SERVICE_NAME,
  resolveGuiBridgeDirs,
  writeGuiBridgeFiles,
  type GuiBridgeRecord,
} from "./rune-gui-bridge.ts";

export {
  GUI_BRIDGE_DIR_ENV,
  GUI_BRIDGE_FILENAME,
  GUI_BRIDGE_SCHEMA_VERSION,
  GUI_PLUGIN_ID,
  PANEL_DISCOVERY_FILENAME,
  PANEL_SERVICE_NAME,
  resolveGuiBridgeDirs,
  writeGuiBridgeFiles,
} from "./rune-gui-bridge.ts";
export const DEFAULT_PANEL_HOST = "127.0.0.1";
export const DEFAULT_PANEL_PORT = 41735;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_PANEL_HTML_BYTES = 10 * 1024 * 1024;
const MAX_HEALTH_BYTES = 16 * 1024;
const HEALTH_TIMEOUT_MS = 600;
const MAX_PORT_FALLBACK_ATTEMPTS = 12;
const DISCOVERY_RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const DISCOVERY_RENAME_RETRY_DELAYS_MS = [15, 30, 60, 90, 120];

function sleepSync(ms: number): void {
  try {
    const buf = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(buf, 0, 0, ms);
  } catch {
    // ignore
  }
}

const STANDALONE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "connect-src 'self'",
  "font-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*",
].join("; ");

export interface PanelToolResult {
  readonly isError?: boolean;
  readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  readonly structuredContent?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export type PanelToolCaller = (name: string, args: Record<string, unknown>) => Promise<PanelToolResult>;

export interface PanelServerOptions {
  readonly dataDir: string;
  readonly callTool: PanelToolCaller;
  readonly panelHtmlPath: string;
  readonly host?: string;
  readonly port?: number;
  readonly token?: string;
  /** Override the Rune plugin-data dirs that receive `gui-bridge.json` (default: resolved from env/host). */
  readonly guiBridgeDirs?: readonly string[];
}

export interface PanelServerInfo {
  /** Base URL without credentials, e.g. `http://127.0.0.1:41735`. */
  readonly url: string;
  /** Ready-to-open bootstrap URL including `?token=` when the token is known. */
  readonly bootstrapUrl: string;
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly reused: boolean;
  readonly pid: number;
  readonly startedAt: string;
}

export interface PanelServerHandle {
  readonly info: PanelServerInfo;
  close(): Promise<void>;
}

interface DiscoveryRecord {
  readonly schemaVersion: number;
  readonly service: string;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly bootstrapUrl: string;
  readonly token: string;
  readonly pid: number;
  readonly startedAt: string;
}

interface HealthRecord {
  readonly ok?: unknown;
  readonly service?: unknown;
  readonly pid?: unknown;
  readonly startedAt?: unknown;
}

function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
}

function urlHostFor(host: string): string {
  const h = host.trim();
  if (h === "0.0.0.0") return "127.0.0.1";
  if (h === "::" || h === "[::]") return "[::1]";
  return h.includes(":") && !h.startsWith("[") ? `[${h}]` : h;
}

function probeHostFor(host: string): string {
  const h = host.trim();
  if (h === "0.0.0.0") return "127.0.0.1";
  if (h === "::" || h === "[::]") return "::1";
  return h.replace(/^\[|\]$/g, "");
}

function buildBaseUrl(host: string, port: number): string {
  return `http://${urlHostFor(host)}:${port}`;
}

function buildBootstrapUrl(baseUrl: string, token: string): string {
  return token ? `${baseUrl}/?token=${encodeURIComponent(token)}` : baseUrl;
}

function readDiscovery(dataDir: string): DiscoveryRecord | null {
  try {
    const file = path.join(dataDir, PANEL_DISCOVERY_FILENAME);
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw) as Partial<DiscoveryRecord>;
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      parsed.service === PANEL_SERVICE_NAME &&
      typeof parsed.token === "string" &&
      typeof parsed.port === "number"
    ) {
      return parsed as DiscoveryRecord;
    }
  } catch {
    // ignore malformed discovery
  }
  return null;
}

function writeDiscoveryAtomic(dataDir: string, record: DiscoveryRecord): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const target = path.join(dataDir, PANEL_DISCOVERY_FILENAME);
    const lockPath = path.join(dataDir, ".panel.json.lock");
    withFileLockSync(lockPath, () => {
      const tmp = path.join(dataDir, `.tmp-panel-${process.pid}-${crypto.randomBytes(6).toString("hex")}.json`);
      const payload = Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8");
      let fd: number | undefined;
      try {
        fd = fs.openSync(tmp, "wx", 0o600);
        let written = 0;
        while (written < payload.length) {
          written += fs.writeSync(fd, payload, written, payload.length - written);
        }
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        for (let attempt = 0; attempt <= DISCOVERY_RENAME_RETRY_DELAYS_MS.length; attempt++) {
          try {
            fs.renameSync(tmp, target);
            return;
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code ?? "";
            if (!DISCOVERY_RENAME_RETRY_CODES.has(code) || attempt === DISCOVERY_RENAME_RETRY_DELAYS_MS.length) {
              throw error;
            }
            sleepSync(DISCOVERY_RENAME_RETRY_DELAYS_MS[attempt]!);
          }
        }
      } finally {
        if (fd !== undefined) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore
          }
        }
        if (fs.existsSync(tmp)) {
          try {
            fs.unlinkSync(tmp);
          } catch {
            // ignore
          }
        }
      }
    });
  } catch {
    // discovery is best-effort; panel still works in-process
  }
}

function removeOwnDiscovery(dataDir: string, token: string, pid: number): void {
  try {
    const existing = readDiscovery(dataDir);
    if (existing && existing.pid === pid && existing.token === token) {
      fs.rmSync(path.join(dataDir, PANEL_DISCOVERY_FILENAME), { force: true });
    }
  } catch {
    // ignore
  }
}

function probeHealth(host: string, port: number): Promise<HealthRecord | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: HealthRecord | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let req: http.ClientRequest;
    try {
      req = http.get(
        {
          host: probeHostFor(host),
          port,
          path: "/api/health",
          headers: { Accept: "application/json" },
          timeout: HEALTH_TIMEOUT_MS,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let total = 0;
          res.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > MAX_HEALTH_BYTES) {
              req.destroy();
              finish(null);
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            if (res.statusCode !== 200) {
              finish(null);
              return;
            }
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as HealthRecord;
              finish(parsed !== null && typeof parsed === "object" ? parsed : null);
            } catch {
              finish(null);
            }
          });
          res.on("error", () => finish(null));
        },
      );
      req.on("timeout", () => {
        req.destroy();
        finish(null);
      });
      req.on("error", () => finish(null));
    } catch {
      finish(null);
    }
  });
}

function buildReusedHandle(host: string, port: number, dataDir: string, startedAtFallback: string): PanelServerHandle {
  const baseUrl = buildBaseUrl(host, port);
  const discovery = readDiscovery(dataDir);
  const matches = discovery !== null && discovery.port === port && discovery.service === PANEL_SERVICE_NAME;
  const token = matches ? discovery.token : "";
  const startedAt = matches && typeof discovery.startedAt === "string" ? discovery.startedAt : startedAtFallback;
  const pid = matches && typeof discovery.pid === "number" ? discovery.pid : 0;
  const info: PanelServerInfo = {
    url: baseUrl,
    bootstrapUrl: buildBootstrapUrl(baseUrl, token),
    host,
    port,
    token,
    reused: true,
    pid,
    startedAt,
  };
  return { info, async close() {} };
}

function timingSafeTokenEquals(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function extractToken(req: http.IncomingMessage, url: URL, allowQuery: boolean): string {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice("bearer ".length).trim();
  }
  const headerToken = req.headers["x-gobp-token"];
  if (typeof headerToken === "string" && headerToken.trim().length > 0) {
    return headerToken.trim();
  }
  if (!allowQuery) return "";
  const queryToken = url.searchParams.get("token");
  return queryToken ?? "";
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload, "utf8"),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders,
  });
  res.end(payload);
}

type BodyReadResult =
  | { readonly kind: "ok"; readonly body: string }
  | { readonly kind: "too_large" }
  | { readonly kind: "aborted" }
  | { readonly kind: "error"; readonly error: unknown };

const OVERSIZE_DRAIN_GRACE_MS = 5_000;

function readRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<BodyReadResult> {
  return new Promise((resolve) => {
    let settled = false;
    let tooLarge = false;
    let total = 0;
    const chunks: Buffer[] = [];
    let drainTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: BodyReadResult): void => {
      if (settled) return;
      settled = true;
      if (drainTimer !== null) clearTimeout(drainTimer);
      resolve(result);
    };
    // Drain the remaining request body before resolving so the client finishes writing and receives the
    // HTTP 413 response cleanly; answering before the body is consumed resets the socket on Windows
    // (ECONNRESET). A bounded grace timer keeps a stalled sender from pinning the request forever.
    const drain = (): void => {
      chunks.length = 0;
      if (drainTimer !== null) return;
      drainTimer = setTimeout(() => finish({ kind: "too_large" }), OVERSIZE_DRAIN_GRACE_MS);
      drainTimer.unref?.();
      req.resume();
    };
    const markTooLarge = (): void => {
      if (tooLarge) return;
      tooLarge = true;
      drain();
    };
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > maxBytes) {
        markTooLarge();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        finish({ kind: "too_large" });
        return;
      }
      finish({ kind: "ok", body: Buffer.concat(chunks).toString("utf8") });
    });
    req.on("error", (error) => {
      if (tooLarge) {
        finish({ kind: "too_large" });
        return;
      }
      finish({ kind: "error", error });
    });
    req.on("aborted", () => {
      if (tooLarge) {
        finish({ kind: "too_large" });
        return;
      }
      finish({ kind: "aborted" });
    });
    const declaredRaw = req.headers["content-length"];
    if (typeof declaredRaw === "string") {
      const declared = Number.parseInt(declaredRaw, 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        markTooLarge();
      }
    }
  });
}

function loadPanelHtml(htmlPath: string): string | null {
  try {
    const stat = fs.statSync(htmlPath);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PANEL_HTML_BYTES) {
      return null;
    }
    return fs.readFileSync(htmlPath, "utf8");
  } catch {
    return null;
  }
}

/**
 * Start (or reuse) the standalone loopback panel server that serves the browser panel UI and bridges
 * `POST /api/tool` to the same MCP tool handlers. First healthy panel wins on a given port; later processes with
 * the same data dir reuse it via `panel.json`.
 */
export async function startPanelServer(options: PanelServerOptions): Promise<PanelServerHandle> {
  const envHost = process.env.GOBP_PANEL_HOST?.trim();
  const host = options.host?.trim() || envHost || DEFAULT_PANEL_HOST;
  const envPortRaw = process.env.GOBP_PANEL_PORT?.trim();
  const envPort = envPortRaw !== undefined && envPortRaw.length > 0 ? Number.parseInt(envPortRaw, 10) : undefined;
  const rawPort = options.port ?? envPort ?? DEFAULT_PANEL_PORT;
  const requestedPort = Number.isFinite(rawPort) && rawPort >= 0 && rawPort <= 65535 ? Math.floor(rawPort) : DEFAULT_PANEL_PORT;
  const startedAt = new Date().toISOString();
  const dataDir = options.dataDir;
  const bridgeDirs = options.guiBridgeDirs ?? resolveGuiBridgeDirs();
  const writeBridge = (info: PanelServerInfo): void => {
    if (bridgeDirs.length === 0 || info.token.trim().length === 0) return;
    const record: GuiBridgeRecord = {
      schemaVersion: GUI_BRIDGE_SCHEMA_VERSION,
      service: PANEL_SERVICE_NAME,
      host: info.host,
      port: info.port,
      url: info.url,
      bootstrapUrl: info.bootstrapUrl,
      token: info.token,
      pid: info.pid,
      startedAt: info.startedAt,
      updatedAt: new Date().toISOString(),
    };
    writeGuiBridgeFiles(record, bridgeDirs);
  };

  // First-wins: if a healthy panel is already listening on the requested port, reuse it.
  if (requestedPort !== 0) {
    const health = await probeHealth(host, requestedPort);
    if (health?.service === PANEL_SERVICE_NAME) {
      const reused = buildReusedHandle(host, requestedPort, dataDir, startedAt);
      writeBridge(reused.info);
      return reused;
    }
  }

  const token = options.token && options.token.trim().length > 0 ? options.token.trim() : crypto.randomBytes(24).toString("hex");
  const panelHtmlPath = options.panelHtmlPath;
  const callTool = options.callTool;

  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse, boundPort: number): Promise<void> => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", `http://${urlHostFor(host)}:${boundPort}`);

      // Host header check guards against DNS rebinding. A missing Host header (HTTP/1.0 or raw socket) is rejected.
      const hostHeader = typeof req.headers.host === "string" ? req.headers.host.toLowerCase() : "";
      const allowedHostnames = new Set([urlHostFor(host).toLowerCase(), probeHostFor(host).toLowerCase(), "127.0.0.1", "localhost", "[::1]", "::1", host.toLowerCase()]);
      let hostOk = hostHeader.length > 0;
      if (hostOk) {
        const parsedHost = (() => {
          try {
            return new URL(`http://${hostHeader}`).hostname.toLowerCase();
          } catch {
            return "";
          }
        })();
        hostOk = allowedHostnames.has(parsedHost) && hostHeader.endsWith(`:${boundPort}`);
      }
      if (!hostOk) {
        sendJson(res, 403, { error: "Forbidden host" });
        return;
      }

      const originHeader = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
      if (originHeader !== undefined) {
        if (originHeader === "null" && url.pathname === "/api/tool") {
          sendJson(res, 403, { error: "Forbidden origin" });
          return;
        }
        if (originHeader !== "null") {
          const allowedOrigins = new Set([
            `http://${urlHostFor(host).toLowerCase()}:${boundPort}`,
            `http://127.0.0.1:${boundPort}`,
            `http://localhost:${boundPort}`,
            `http://[::1]:${boundPort}`,
          ]);
          if (!allowedOrigins.has(originHeader.toLowerCase())) {
            sendJson(res, 403, { error: "Forbidden origin" });
            return;
          }
        }
      }

      if (url.pathname === "/api/health") {
        if (method !== "GET") {
          sendJson(res, 405, { error: "Method not allowed" });
          return;
        }
        sendJson(res, 200, { ok: true, service: PANEL_SERVICE_NAME, pid: process.pid, startedAt });
        return;
      }

      if (url.pathname === "/api/panel-url" || url.pathname === "/api/tool") {
        // Query-string tokens are accepted only for the GET /api/panel-url bootstrap route; POST /api/tool requires
        // a header token (Authorization: Bearer or X-GOBP-Token) so it never leaks into URLs/logs.
        const allowQueryToken = method === "GET" && url.pathname === "/api/panel-url";
        const provided = extractToken(req, url, allowQueryToken);
        if (!timingSafeTokenEquals(token, provided)) {
          sendJson(res, 401, { error: "Unauthorized" });
          return;
        }
        if (url.pathname === "/api/panel-url") {
          if (method !== "GET") {
            sendJson(res, 405, { error: "Method not allowed" });
            return;
          }
          const baseUrl = buildBaseUrl(host, boundPort);
          sendJson(res, 200, { url: baseUrl, bootstrapUrl: buildBootstrapUrl(baseUrl, token) });
          return;
        }
        if (method !== "POST") {
          sendJson(res, 405, { error: "Method not allowed" });
          return;
        }
        const contentType = typeof req.headers["content-type"] === "string" ? req.headers["content-type"].toLowerCase() : "";
        if (!contentType.includes("application/json")) {
          sendJson(res, 415, { error: "Content-Type must be application/json" });
          return;
        }
        const bodyResult = await readRequestBody(req, MAX_BODY_BYTES);
        if (bodyResult.kind === "too_large") {
          sendJson(res, 413, { error: "Request body too large" }, { Connection: "close" });
          return;
        }
        if (bodyResult.kind === "aborted") {
          if (!res.destroyed && !res.writableEnded) {
            sendJson(res, 400, { error: "Request body aborted" });
          }
          return;
        }
        if (bodyResult.kind === "error") {
          if (!res.destroyed && !res.writableEnded) {
            sendJson(res, 400, { error: "Failed to read request body" });
          }
          return;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(bodyResult.body);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
          sendJson(res, 400, { error: "Body must be a JSON object { name, args }" });
          return;
        }
        const body = payload as { name?: unknown; args?: unknown };
        if (typeof body.name !== "string" || body.name.trim().length === 0) {
          sendJson(res, 400, { error: "Missing tool name" });
          return;
        }
        const args =
          body.args !== null && body.args !== undefined && typeof body.args === "object" && !Array.isArray(body.args)
            ? (body.args as Record<string, unknown>)
            : {};
        try {
          const result = await callTool(body.name.trim(), args);
          sendJson(res, 200, result);
        } catch (error) {
          sendJson(res, 500, { error: `Tool execution failed: ${error instanceof Error ? error.message : String(error)}` });
        }
        return;
      }

      if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html" || url.pathname === "/panel.html")) {
        const html = loadPanelHtml(panelHtmlPath);
        if (html === null) {
          res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
          res.end("Panel UI asset not found.");
          return;
        }
        const body = Buffer.from(html, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": body.length,
          "Content-Security-Policy": STANDALONE_CSP,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        });
        res.end(body);
        return;
      }

      if (method === "GET" && url.pathname === "/favicon.ico") {
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      try {
        sendJson(res, 500, { error: `Panel request failed: ${error instanceof Error ? error.message : String(error)}` });
      } catch {
        // response already closed
      }
    }
  };

  const server = http.createServer((req, res) => {
    const addr = server.address();
    const boundPort = typeof addr === "object" && addr ? addr.port : requestedPort;
    void handleRequest(req, res, boundPort);
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;

  const tryListen = (port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException): void => {
        server.removeListener("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.removeListener("error", onError);
        const addr = server.address();
        resolve(typeof addr === "object" && addr ? addr.port : port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });

  const attempts = requestedPort === 0 ? 1 : MAX_PORT_FALLBACK_ATTEMPTS;
  let boundPort: number | undefined;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const candidate = requestedPort === 0 ? 0 : requestedPort + attempt;
    if (candidate > 65535) break;
    try {
      boundPort = await tryListen(candidate);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EADDRINUSE" && requestedPort !== 0) {
        const health = await probeHealth(host, candidate);
        if (health?.service === PANEL_SERVICE_NAME) {
          try {
            server.close();
          } catch {
            // ignore
          }
          // First healthy panel wins; reuse it.
          const reused = buildReusedHandle(host, candidate, dataDir, startedAt);
          writeBridge(reused.info);
          return reused;
        }
        continue;
      }
      try {
        server.close();
      } catch {
        // ignore
      }
      throw error;
    }
  }
  if (boundPort === undefined) {
    try {
      server.close();
    } catch {
      // ignore
    }
    throw new Error(`Unable to bind panel server on ${host}:${requestedPort}`);
  }

  const baseUrl = buildBaseUrl(host, boundPort);
  const bootstrapUrl = buildBootstrapUrl(baseUrl, token);
  const info: PanelServerInfo = {
    url: baseUrl,
    bootstrapUrl,
    host,
    port: boundPort,
    token,
    reused: false,
    pid: process.pid,
    startedAt,
  };
  writeDiscoveryAtomic(dataDir, {
    schemaVersion: 1,
    service: PANEL_SERVICE_NAME,
    host,
    port: boundPort,
    url: baseUrl,
    bootstrapUrl,
    token,
    pid: process.pid,
    startedAt,
  });
  writeBridge(info);

  let closed = false;
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      if (closed) {
        resolve();
        return;
      }
      closed = true;
      removeOwnDiscovery(dataDir, token, process.pid);
      try {
        server.close(() => resolve());
        // Close idle keep-alive sockets promptly so MCP shutdown is not delayed.
        server.closeAllConnections?.();
      } catch {
        resolve();
      }
      const timer = setTimeout(resolve, 250);
      timer.unref?.();
    });

  return { info, close };
}

export { isLoopbackHost };
