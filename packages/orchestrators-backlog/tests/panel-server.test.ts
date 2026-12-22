import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_PANEL_HOST,
  GUI_BRIDGE_DIR_ENV,
  GUI_BRIDGE_FILENAME,
  PANEL_DISCOVERY_FILENAME,
  PANEL_SERVICE_NAME,
  isLoopbackHost,
  startPanelServer,
  type PanelServerHandle,
  type PanelToolResult,
} from "../src/panel-server.ts";

const tempDirs: string[] = [];
const handles: PanelServerHandle[] = [];
const ENV_KEYS = ["GOBP_PANEL_HOST", "GOBP_PANEL_PORT", GUI_BRIDGE_DIR_ENV] as const;
const savedEnv: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) savedEnv[key] = process.env[key];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-panel-"));
  tempDirs.push(dir);
  return dir;
}

function makePanelHtml(dir: string, marker = "GOBP_STANDALONE_PANEL_FIXTURE"): string {
  const file = path.join(dir, "panel.html");
  fs.writeFileSync(file, `<!doctype html><html><body><div id="root">${marker}</div></body></html>`, "utf8");
  return file;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

function request(
  port: number,
  method: string,
  pathname: string,
  options: {
    headers?: Record<string, string>;
    body?: string;
    host?: string;
    omitContentLength?: boolean;
  } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.host !== undefined) headers.Host = options.host;
    if (options.body !== undefined && !options.omitContentLength) {
      headers["Content-Length"] = String(Buffer.byteLength(options.body, "utf8"));
    }
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: pathname,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function halfClosedRawRequest(port: number, raw: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.write(raw);
      socket.end();
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("error", reject);
    socket.setTimeout(3000, () => {
      socket.destroy();
      reject(new Error("half-closed request timeout"));
    });
  });
}

/** Send a raw HTTP/1.0 request with no Host header and resolve the raw response text. */
function rawRequest(port: number, raw: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => socket.write(raw));
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("error", reject);
    socket.setTimeout(3000, () => {
      socket.destroy();
      reject(new Error("raw request timeout"));
    });
  });
}

afterEach(async () => {
  while (handles.length > 0) {
    const handle = handles.pop()!;
    try {
      await handle.close();
    } catch {
      // ignore
    }
  }
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

async function startTestPanel(options: {
  callTool?: (name: string, args: Record<string, unknown>) => Promise<PanelToolResult>;
  token?: string;
  port?: number;
  dataDir?: string;
  host?: string;
  panelHtmlPath?: string;
  /** Directory that receives gui-bridge.json; defaults to a temp dir so tests never touch Rune's dirs. */
  guiBridgeDir?: string;
  /** Let GOBP_PANEL_HOST / GOBP_PANEL_PORT environment defaults apply instead of ephemeral test defaults. */
  envDefaults?: boolean;
} = {}) {
  const dir = options.dataDir ?? makeTempDir();
  const htmlPath = options.panelHtmlPath ?? makePanelHtml(dir);
  const guiBridgeDir = options.guiBridgeDir ?? makeTempDir();
  process.env[GUI_BRIDGE_DIR_ENV] = guiBridgeDir;
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  // Default to an ephemeral port and explicit loopback host so ambient env vars or an
  // already-running production panel on the default port cannot interfere with tests.
  const binding = options.envDefaults
    ? {
        ...(options.port !== undefined ? { port: options.port } : {}),
        ...(options.host !== undefined ? { host: options.host } : {}),
      }
    : { port: options.port ?? 0, host: options.host ?? DEFAULT_PANEL_HOST };
  const handle = await startPanelServer({
    dataDir: dir,
    panelHtmlPath: htmlPath,
    callTool:
      options.callTool ??
      (async (name, args) => {
        calls.push({ name, args });
        return {
          content: [{ type: "text", text: `ok:${name}` }],
          structuredContent: { echoedName: name, echoedArgs: args },
        };
      }),
    ...(options.token !== undefined ? { token: options.token } : {}),
    ...binding,
  });
  handles.push(handle);
  return { handle, calls, dataDir: dir, htmlPath, guiBridgeDir };
}

describe("standalone loopback panel server", () => {
  test("serves /api/health, /api/panel-url, standalone HTML with strict CSP, favicon, and 404", async () => {
    const { handle, htmlPath, dataDir } = await startTestPanel({ token: "t".repeat(32) });
    const port = handle.info.port;
    expect(handle.info.reused).toBe(false);
    expect(handle.info.host).toBe(DEFAULT_PANEL_HOST);
    expect(handle.info.url).toBe(`http://127.0.0.1:${port}`);
    expect(handle.info.bootstrapUrl).toBe(`http://127.0.0.1:${port}/?token=${encodeURIComponent("t".repeat(32))}`);

    const health = await request(port, "GET", "/api/health");
    expect(health.status).toBe(200);
    const healthJson = JSON.parse(health.text);
    expect(healthJson.ok).toBe(true);
    expect(healthJson.service).toBe(PANEL_SERVICE_NAME);
    expect(healthJson.pid).toBe(process.pid);
    expect(typeof healthJson.startedAt).toBe("string");
    expect(health.headers["cache-control"]).toBe("no-store");
    expect(health.headers["x-content-type-options"]).toBe("nosniff");

    const postHealth = await request(port, "POST", "/api/health");
    expect(postHealth.status).toBe(405);

    const panelUrl = await request(port, "GET", "/api/panel-url", {
      headers: { Authorization: "Bearer " + "t".repeat(32) },
    });
    expect(panelUrl.status).toBe(200);
    const panelUrlJson = JSON.parse(panelUrl.text);
    expect(panelUrlJson.url).toBe(handle.info.url);
    expect(panelUrlJson.bootstrapUrl).toBe(handle.info.bootstrapUrl);
    expect(fs.existsSync(htmlPath)).toBe(true);

    const discovery = JSON.parse(fs.readFileSync(path.join(dataDir, PANEL_DISCOVERY_FILENAME), "utf8"));
    expect(discovery.service).toBe(PANEL_SERVICE_NAME);
    expect(discovery.token).toBe("t".repeat(32));

    for (const route of ["/", "/index.html", "/panel.html"]) {
      const page = await request(port, "GET", route);
      expect(page.status).toBe(200);
      expect(page.headers["content-type"]).toContain("text/html");
      expect(page.text).toContain("GOBP_STANDALONE_PANEL_FIXTURE");
      const csp = String(page.headers["content-security-policy"]);
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("connect-src 'self'");
      expect(csp).toContain("frame-src 'none'");
      expect(csp).toContain(
        "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*",
      );
      expect(csp).not.toContain("https:");
      expect(page.headers["referrer-policy"]).toBe("no-referrer");
    }

    const favicon = await request(port, "GET", "/favicon.ico");
    expect(favicon.status).toBe(204);

    const missing = await request(port, "GET", "/api/nope");
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.text).error).toBe("Not found");
  });

  test("returns 503 when the standalone panel HTML asset is missing", async () => {
    const dir = makeTempDir();
    const { handle } = await startTestPanel({ panelHtmlPath: path.join(dir, "does-not-exist.html") });
    const page = await request(handle.info.port, "GET", "/");
    expect(page.status).toBe(503);
    expect(page.text).toContain("Panel UI asset not found");
  });

  test("rejects missing and wrong tokens on /api/tool and /api/panel-url with 401", async () => {
    const token = "a".repeat(48);
    const { handle, calls } = await startTestPanel({ token });
    const port = handle.info.port;
    const body = JSON.stringify({ name: "app_list_sessions", args: {} });

    const noToken = await request(port, "POST", "/api/tool", {
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(noToken.status).toBe(401);

    const wrongBearer = await request(port, "POST", "/api/tool", {
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token" },
      body,
    });
    expect(wrongBearer.status).toBe(401);

    const wrongHeader = await request(port, "POST", "/api/tool", {
      headers: { "Content-Type": "application/json", "x-gobp-token": "nope" },
      body,
    });
    expect(wrongHeader.status).toBe(401);

    const wrongQuery = await request(port, "POST", "/api/tool?token=nope", {
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(wrongQuery.status).toBe(401);

    const panelUrlNoToken = await request(port, "GET", "/api/panel-url");
    expect(panelUrlNoToken.status).toBe(401);

    expect(calls.length).toBe(0);
  });

  test("accepts the token via Authorization Bearer and x-gobp-token on /api/tool; query token only on GET bootstrap routes", async () => {
    const token = "b".repeat(48);
    const { handle, calls } = await startTestPanel({ token });
    const port = handle.info.port;

    const viaBearer = await request(port, "POST", "/api/tool", {
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: "app_list_sessions", args: { limit: 5 } }),
    });
    expect(viaBearer.status).toBe(200);
    expect(JSON.parse(viaBearer.text)).toEqual({
      content: [{ type: "text", text: "ok:app_list_sessions" }],
      structuredContent: { echoedName: "app_list_sessions", echoedArgs: { limit: 5 } },
    });

    const viaHeader = await request(port, "POST", "/api/tool", {
      headers: { "Content-Type": "application/json", "x-gobp-token": token },
      body: JSON.stringify({ name: "open_orchestrator_panel", args: { defaultTab: "backlog" } }),
    });
    expect(viaHeader.status).toBe(200);
    expect(JSON.parse(viaHeader.text).structuredContent).toEqual({
      echoedName: "open_orchestrator_panel",
      echoedArgs: { defaultTab: "backlog" },
    });

    // Query-string tokens are rejected on POST /api/tool (header required).
    const viaQuery = await request(port, "POST", `/api/tool?token=${encodeURIComponent(token)}`, {
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ name: "app_get_session_tree", args: {} }),
    });
    expect(viaQuery.status).toBe(401);

    // GET bootstrap routes accept the query-string token.
    const panelUrlViaQuery = await request(port, "GET", `/api/panel-url?token=${encodeURIComponent(token)}`);
    expect(panelUrlViaQuery.status).toBe(200);
    expect(JSON.parse(panelUrlViaQuery.text).url).toBe(handle.info.url);
    const htmlViaQuery = await request(port, "GET", `/?token=${encodeURIComponent(token)}`);
    expect(htmlViaQuery.status).toBe(200);
    expect(htmlViaQuery.text).toContain("GOBP_STANDALONE_PANEL_FIXTURE");

    expect(calls.map((c) => c.name)).toEqual(["app_list_sessions", "open_orchestrator_panel"]);
    expect(calls[0]!.args).toEqual({ limit: 5 });
  });

  test("rejects missing Host, Origin: null on /api/tool, and query tokens on POST /api/tool", async () => {
    const token = "e".repeat(48);
    const { handle, calls } = await startTestPanel({ token });
    const port = handle.info.port;
    const auth = { Authorization: `Bearer ${token}` };

    const missingHostHealth = await rawRequest(port, "GET /api/health HTTP/1.0\r\n\r\n");
    expect(missingHostHealth).toContain("403");
    expect(missingHostHealth).toContain("Forbidden host");

    const rawBody = JSON.stringify({ name: "app_list_sessions", args: {} });
    const missingHostTool = await rawRequest(
      port,
      `POST /api/tool HTTP/1.0\r\n` +
        `Content-Type: application/json\r\n` +
        `Authorization: Bearer ${token}\r\n` +
        `Content-Length: ${Buffer.byteLength(rawBody, "utf8")}\r\n\r\n` +
        rawBody,
    );
    expect(missingHostTool).toContain("403");
    expect(missingHostTool).toContain("Forbidden host");

    const nullOriginTool = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json", Origin: "null" },
      body: JSON.stringify({ name: "app_list_sessions", args: {} }),
    });
    expect(nullOriginTool.status).toBe(403);
    expect(JSON.parse(nullOriginTool.text).error).toBe("Forbidden origin");

    const queryTokenTool = await request(port, "POST", `/api/tool?token=${encodeURIComponent(token)}`, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "app_list_sessions", args: {} }),
    });
    expect(queryTokenTool.status).toBe(401);

    expect(calls.length).toBe(0);
  });

  test("validates method, content type, JSON body, tool name, and surfaces tool errors", async () => {
    const token = "c".repeat(48);
    const { handle } = await startTestPanel({
      token,
      callTool: async (name) => {
        if (name === "boom") throw new Error("kaboom");
        return { content: [{ type: "text", text: "ok" }] };
      },
    });
    const port = handle.info.port;
    const auth = { Authorization: `Bearer ${token}` };

    const getTool = await request(port, "GET", "/api/tool", { headers: auth });
    expect(getTool.status).toBe(405);

    const postPanelUrl = await request(port, "POST", "/api/panel-url", { headers: auth });
    expect(postPanelUrl.status).toBe(405);

    const wrongType = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "text/plain" },
      body: "{}",
    });
    expect(wrongType.status).toBe(415);

    const invalidJson = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json" },
      body: "{not json",
    });
    expect(invalidJson.status).toBe(400);

    const arrayBody = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json" },
      body: "[]",
    });
    expect(arrayBody.status).toBe(400);

    const missingName = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ args: {} }),
    });
    expect(missingName.status).toBe(400);

    const blankName = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "   " }),
    });
    expect(blankName.status).toBe(400);

    const thrown = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "boom", args: {} }),
    });
    expect(thrown.status).toBe(500);
    expect(JSON.parse(thrown.text).error).toContain("kaboom");

    const omittedArgs = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "app_get_review_settings" }),
    });
    expect(omittedArgs.status).toBe(200);
  });

  test("returns clean HTTP 413 JSON for oversized /api/tool payloads with Content-Length", async () => {
    const token = "f".repeat(48);
    const { handle, calls } = await startTestPanel({ token });
    const port = handle.info.port;
    const body = JSON.stringify({ name: "app_list_sessions", args: { blob: "x".repeat(2 * 1024 * 1024 + 1024) } });

    let response: RawResponse | undefined;
    let requestError: unknown;
    try {
      response = await request(port, "POST", "/api/tool", {
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body,
      });
    } catch (error) {
      requestError = error;
    }
    expect(requestError).toBeUndefined();
    expect(response?.status).toBe(413);
    expect(JSON.parse(response!.text).error).toBe("Request body too large");
    expect(calls.length).toBe(0);
  });

  test("returns clean HTTP 413 JSON for oversized /api/tool payloads without Content-Length", async () => {
    const token = "f".repeat(48);
    const { handle, calls } = await startTestPanel({ token });
    const port = handle.info.port;
    const body = JSON.stringify({ name: "app_list_sessions", args: { blob: "x".repeat(2 * 1024 * 1024 + 1024) } });

    let response: RawResponse | undefined;
    let requestError: unknown;
    try {
      response = await request(port, "POST", "/api/tool", {
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body,
        omitContentLength: true,
      });
    } catch (error) {
      requestError = error;
    }
    expect(requestError).toBeUndefined();
    expect(response?.status).toBe(413);
    expect(JSON.parse(response!.text).error).toBe("Request body too large");
    expect(calls.length).toBe(0);
  });

  test("does not conflate aborted request bodies with HTTP 413", async () => {
    const token = "f".repeat(48);
    const { handle } = await startTestPanel({ token });
    const port = handle.info.port;
    const response = await halfClosedRawRequest(
      port,
      `POST /api/tool HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Content-Type: application/json\r\n` +
        `Authorization: Bearer ${token}\r\n` +
        `Content-Length: 100\r\n\r\n` +
        `{"name":`,
    );
    expect(response).not.toContain("413");
    expect(response).toContain("400");
    const health = await request(port, "GET", "/api/health");
    expect(health.status).toBe(200);
  });

  test("keeps the previous panel.json and cleans temp files when discovery rename fails", async () => {
    const port = await freePort();
    const dataDir = makeTempDir();
    const htmlPath = makePanelHtml(dataDir);
    const discoveryPath = path.join(dataDir, PANEL_DISCOVERY_FILENAME);
    const previous = JSON.stringify({
      schemaVersion: 1,
      service: PANEL_SERVICE_NAME,
      host: "127.0.0.1",
      port: 1,
      url: "http://127.0.0.1:1",
      bootstrapUrl: "http://127.0.0.1:1/?token=old",
      token: "old",
      pid: 999999,
      startedAt: "2026-01-01T00:00:00.000Z",
    });
    fs.writeFileSync(discoveryPath, previous, "utf8");
    const originalRename = fs.renameSync;
    let panelRenameAttempts = 0;
    try {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
        if (String(to) === discoveryPath) {
          panelRenameAttempts++;
          throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
        }
        return (originalRename as (from: fs.PathLike, to: fs.PathLike) => void)(from, to);
      }) as typeof fs.renameSync;
      const { handle } = await startTestPanel({ port, dataDir, panelHtmlPath: htmlPath });
      expect(handle.info.reused).toBe(false);
      expect(panelRenameAttempts).toBeGreaterThan(0);
      expect(fs.readFileSync(discoveryPath, "utf8")).toBe(previous);
      expect(fs.readdirSync(dataDir).filter((name) => name.startsWith(".tmp-panel-"))).toEqual([]);
      const health = await request(handle.info.port, "GET", "/api/health");
      expect(health.status).toBe(200);
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    }
  });

  test("enforces Host header DNS-rebinding guard and Origin allow-list", async () => {
    const token = "d".repeat(48);
    const { handle } = await startTestPanel({ token });
    const port = handle.info.port;
    const auth = { Authorization: `Bearer ${token}` };

    const badHost = await request(port, "GET", "/api/health", { host: `evil.example:${port}` });
    expect(badHost.status).toBe(403);
    expect(JSON.parse(badHost.text).error).toBe("Forbidden host");

    const wrongPortHost = await request(port, "GET", "/api/health", { host: `127.0.0.1:${port + 1}` });
    expect(wrongPortHost.status).toBe(403);

    const allowedHost = await request(port, "GET", "/api/health", { host: `localhost:${port}` });
    expect(allowedHost.status).toBe(200);

    const badOrigin = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json", Origin: "http://evil.example" },
      body: JSON.stringify({ name: "app_list_sessions", args: {} }),
    });
    expect(badOrigin.status).toBe(403);
    expect(JSON.parse(badOrigin.text).error).toBe("Forbidden origin");

    const goodOrigin = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ name: "app_list_sessions", args: {} }),
    });
    expect(goodOrigin.status).toBe(200);

    const localhostOrigin = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json", Origin: `http://localhost:${port}` },
      body: JSON.stringify({ name: "app_list_sessions", args: {} }),
    });
    expect(localhostOrigin.status).toBe(200);

    const nullOrigin = await request(port, "POST", "/api/tool", {
      headers: { ...auth, "Content-Type": "application/json", Origin: "null" },
      body: JSON.stringify({ name: "app_list_sessions", args: {} }),
    });
    expect(nullOrigin.status).toBe(403);
    expect(JSON.parse(nullOrigin.text).error).toBe("Forbidden origin");

    const badOriginHealth = await request(port, "GET", "/api/health", {
      headers: { Origin: "http://evil.example" },
    });
    expect(badOriginHealth.status).toBe(403);
  });

  test("first healthy panel wins: a second server on the same port reuses it via panel.json", async () => {
    const port = await freePort();
    const dataDir = makeTempDir();
    const htmlPath = makePanelHtml(dataDir);
    const { handle: first } = await startTestPanel({ port, dataDir, panelHtmlPath: htmlPath });
    expect(first.info.reused).toBe(false);
    expect(first.info.port).toBe(port);

    const discoveryPath = path.join(dataDir, PANEL_DISCOVERY_FILENAME);
    expect(fs.existsSync(discoveryPath)).toBe(true);
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, "utf8"));
    expect(discovery.service).toBe(PANEL_SERVICE_NAME);
    expect(discovery.port).toBe(port);
    expect(discovery.token).toBe(first.info.token);
    expect(discovery.pid).toBe(process.pid);

    const { handle: second } = await startTestPanel({ port, dataDir, panelHtmlPath: htmlPath });
    expect(second.info.reused).toBe(true);
    expect(second.info.port).toBe(port);
    expect(second.info.url).toBe(first.info.url);
    expect(second.info.token).toBe(first.info.token);
    expect(second.info.pid).toBe(first.info.pid);
    expect(second.info.bootstrapUrl).toBe(first.info.bootstrapUrl);

    // Closing the reused handle must not disturb the first server or discovery.
    await second.close();
    expect(fs.existsSync(discoveryPath)).toBe(true);
    const health = await request(port, "GET", "/api/health");
    expect(health.status).toBe(200);

    // Closing the owner removes its discovery record and frees the port.
    await first.close();
    expect(fs.existsSync(discoveryPath)).toBe(false);
  });

  test("falls back to the next port when the requested port is held by a non-panel listener", async () => {
    const port = await freePort();
    const blocker = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("not the panel");
    });
    await new Promise<void>((resolve) => blocker.listen(port, "127.0.0.1", () => resolve()));
    try {
      const { handle } = await startTestPanel({ port });
      expect(handle.info.reused).toBe(false);
      expect(handle.info.port).toBeGreaterThan(port);
      const health = await request(handle.info.port, "GET", "/api/health");
      expect(health.status).toBe(200);
      expect(JSON.parse(health.text).service).toBe(PANEL_SERVICE_NAME);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  test("honors GOBP_PANEL_HOST and GOBP_PANEL_PORT environment defaults", async () => {
    const port = await freePort();
    process.env.GOBP_PANEL_HOST = "127.0.0.1";
    process.env.GOBP_PANEL_PORT = String(port);
    const { handle } = await startTestPanel({ envDefaults: true });
    expect(handle.info.host).toBe("127.0.0.1");
    expect(handle.info.port).toBe(port);
    expect(handle.info.url).toBe(`http://127.0.0.1:${port}`);
  });

  test("writes gui-bridge.json for the Rune GUI plugin on fresh start and reuse", async () => {
    const port = await freePort();
    const dataDir = makeTempDir();
    const htmlPath = makePanelHtml(dataDir);
    const bridgeDir = makeTempDir();
    const { handle: first } = await startTestPanel({
      port,
      dataDir,
      panelHtmlPath: htmlPath,
      guiBridgeDir: bridgeDir,
      token: "g".repeat(32),
    });
    const bridgePath = path.join(bridgeDir, GUI_BRIDGE_FILENAME);
    expect(fs.existsSync(bridgePath)).toBe(true);
    const record = JSON.parse(fs.readFileSync(bridgePath, "utf8"));
    expect(record.schemaVersion).toBe(1);
    expect(record.service).toBe(PANEL_SERVICE_NAME);
    expect(record.host).toBe(DEFAULT_PANEL_HOST);
    expect(record.port).toBe(port);
    expect(record.url).toBe(first.info.url);
    expect(record.bootstrapUrl).toBe(first.info.bootstrapUrl);
    expect(record.token).toBe("g".repeat(32));
    expect(record.pid).toBe(process.pid);
    expect(record.startedAt).toBe(first.info.startedAt);
    expect(typeof record.updatedAt).toBe("string");
    expect(Number.isNaN(Date.parse(record.updatedAt))).toBe(false);

    // A second process that reuses the healthy panel writes the bridge with the discovered token.
    const reuseBridgeDir = makeTempDir();
    const { handle: second } = await startTestPanel({
      port,
      dataDir,
      panelHtmlPath: htmlPath,
      guiBridgeDir: reuseBridgeDir,
    });
    expect(second.info.reused).toBe(true);
    const reusedPath = path.join(reuseBridgeDir, GUI_BRIDGE_FILENAME);
    expect(fs.existsSync(reusedPath)).toBe(true);
    const reusedRecord = JSON.parse(fs.readFileSync(reusedPath, "utf8"));
    expect(reusedRecord.service).toBe(PANEL_SERVICE_NAME);
    expect(reusedRecord.token).toBe(first.info.token);
    expect(reusedRecord.url).toBe(first.info.url);
    expect(reusedRecord.startedAt).toBe(first.info.startedAt);
  });

  test("explicit guiBridgeDirs option wins over GOBP_RUNE_PLUGIN_DATA_DIR", async () => {
    const dataDir = makeTempDir();
    const htmlPath = makePanelHtml(dataDir);
    const envDir = makeTempDir();
    const explicitDir = makeTempDir();
    const saved = process.env[GUI_BRIDGE_DIR_ENV];
    process.env[GUI_BRIDGE_DIR_ENV] = envDir;
    try {
      const handle = await startPanelServer({
        dataDir,
        panelHtmlPath: htmlPath,
        port: 0,
        host: DEFAULT_PANEL_HOST,
        guiBridgeDirs: [explicitDir],
        callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
      });
      handles.push(handle);
      expect(fs.existsSync(path.join(explicitDir, GUI_BRIDGE_FILENAME))).toBe(true);
      expect(fs.existsSync(path.join(envDir, GUI_BRIDGE_FILENAME))).toBe(false);
    } finally {
      if (saved === undefined) delete process.env[GUI_BRIDGE_DIR_ENV];
      else process.env[GUI_BRIDGE_DIR_ENV] = saved;
    }
  });

  test("isLoopbackHost recognizes only loopback forms", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("192.168.1.5")).toBe(false);
    expect(isLoopbackHost("evil.example")).toBe(false);
  });
});
