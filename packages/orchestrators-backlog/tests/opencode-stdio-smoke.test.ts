import { afterEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createSampleOpencodeFixture,
  ROOT_ID,
  SUB_ORCH_ID,
  CHILD_RUN_ID,
  CHILD_IDLE_ID,
  CHILD_KILLED_ID,
  GRANDCHILD_ID,
} from "./helpers/opencode-fixture.ts";

const ROOT = path.resolve(import.meta.dir, "..");
const SERVER_PATH = path.join(ROOT, "dist", "server.mjs");
const PANEL_DISCOVERY_FILENAME = "panel.json";
const PANEL_SERVICE_NAME = "orchestrator-backlog-panel";

const EXPECTED_TOOLS = [
  "open_orchestrator_panel",
  "open_agents_panel",
  "open_backlog_panel",
  "open_review_policy_panel",
  "open_stalled_agents_panel",
  "open_threads_panel",
  "app_resolve_recipient",
  "app_detect_stalls",
  "app_build_stall_recovery_plan",
  "app_get_review_settings",
  "app_list_sessions",
  "app_get_session_tree",
  "app_get_agent_proof",
  "app_list_backlog",
  "app_upsert_backlog_item",
  "app_delete_backlog_item",
  "app_reorder_backlog",
  "app_export_backlog",
  "app_import_backlog",
  "app_upsert_review_settings",
  "app_delete_review_settings",
  "app_list_threads",
  "app_get_thread",
  "app_create_thread",
  "app_update_thread",
  "app_delete_thread",
  "app_reorder_threads",
  "app_add_thread_member",
  "app_remove_thread_member",
  "app_reconcile_threads",
];

const tempDirs: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-oc-stdio-"));
  tempDirs.push(dir);
  return dir;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  while (children.length > 0) {
    const child = children.pop()!;
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    if (child.exitCode === null) {
      await Promise.race([new Promise((r) => child.once("exit", r)), sleep(1000)]);
    }
    if (child.exitCode === null) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(100);
      }
    }
  }
});

interface JsonRpcResponse {
  id?: number;
  result?: any;
  error?: { code?: number; message?: string };
  timeout?: boolean;
}

function spawnServer(args: string[]): {
  child: ChildProcessWithoutNullStreams;
  guiBridgeDir: string;
  call: (method: string, params: unknown, timeoutMs?: number) => Promise<JsonRpcResponse>;
  notify: (method: string, params?: unknown) => void;
  stderr: () => string;
  exited: () => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
} {
  // Hermetic isolation: never auto-detect a real Rune channel plugin-data dir and overwrite the
  // live gui-bridge.json from a test panel server.
  const guiBridgeDir = makeTempDir();
  const child = spawn(process.execPath, [SERVER_PATH, ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      DO_NOT_TRACK: "1",
      GOBP_PANEL_HOST: "127.0.0.1",
      GOBP_RUNE_PLUGIN_DATA_DIR: guiBridgeDir,
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  children.push(child);
  let buf = "";
  let stderrText = "";
  const pending = new Map<number, (msg: JsonRpcResponse) => void>();
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => {
      exitInfo = { code, signal };
      resolve({ code, signal });
      for (const cb of pending.values()) cb({ timeout: true });
      pending.clear();
    });
  });
  child.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let idx: number;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as JsonRpcResponse;
        if (msg.id !== undefined && pending.has(msg.id)) {
          const cb = pending.get(msg.id)!;
          pending.delete(msg.id);
          cb(msg);
        }
      } catch {
        // ignore non-JSON stdout padding
      }
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderrText += chunk.toString("utf8");
  });
  let nextId = 1;
  const call = (method: string, params: unknown, timeoutMs = 20_000): Promise<JsonRpcResponse> =>
    new Promise((resolve) => {
      if (exitInfo) {
        resolve({ timeout: true });
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ timeout: true });
      }, timeoutMs);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const notify = (method: string, params?: unknown): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) })}\n`);
  };
  return {
    child,
    guiBridgeDir,
    call,
    notify,
    stderr: () => stderrText,
    exited: () => exitPromise,
  };
}

function collectNodeIds(tree: any): string[] {
  const ids: string[] = [];
  const visit = (node: any): void => {
    if (!node || typeof node !== "object") return;
    if (typeof node.conversationId === "string") ids.push(node.conversationId);
    if (Array.isArray(node.children)) for (const c of node.children) visit(c);
    if (Array.isArray(node.subagents)) for (const c of node.subagents) visit(c);
  };
  visit(tree?.root ?? tree);
  return ids;
}

describe("built stdio MCP smoke (OpenCode surface)", () => {
  test(
    "dist/server.mjs exposes 30 model-visible tools, loads the fixture tree, and serves the loopback panel bridge",
    async () => {
      expect(fs.existsSync(SERVER_PATH)).toBe(true);
      const base = makeTempDir();
      const fx = createSampleOpencodeFixture(base);
      const dataDir = path.join(base, "data dir with spaces");
      fs.mkdirSync(dataDir, { recursive: true });

      const server = spawnServer([
        `--data_dir=${dataDir}`,
        `--opencode_db=${fx.dbPath}`,
        "--surface=opencode",
        "--panel_port=0",
      ]);

      const init = await server.call("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "gobp-opencode-smoke-test", version: "1.0.0" },
      });
      expect(init.timeout).toBeUndefined();
      expect(init.result?.serverInfo).toBeTruthy();
      server.notify("notifications/initialized");

      const list = await server.call("tools/list", {});
      expect(list.timeout).toBeUndefined();
      const tools = (list.result?.tools ?? []) as Array<{ name: string; _meta?: any }>;
      const names = tools.map((t) => t.name).sort();
      expect(names).toEqual([...EXPECTED_TOOLS].sort());
      expect(names.length).toBe(30);
      for (const tool of tools) {
        const visibility = tool._meta?.ui?.visibility;
        expect(Array.isArray(visibility)).toBe(true);
        expect(visibility).toContain("model");
        expect(visibility).toContain("app");
      }

      const panel = await server.call("tools/call", { name: "open_orchestrator_panel", arguments: {} });
      expect(panel.timeout).toBeUndefined();
      expect(panel.error).toBeUndefined();
      expect(panel.result?.isError).not.toBe(true);
      const panelText = String(panel.result?.content?.[0]?.text ?? "");
      const structured = panel.result?.structuredContent as Record<string, any>;
      expect(structured).toBeTruthy();
      expect(panelText).toContain(ROOT_ID);
      expect(structured.activeSessionId).toBeTruthy();
      expect(Array.isArray(structured.sessions)).toBe(true);
      const sessionIds = (structured.sessions as Array<{ sessionId?: string; id?: string }>).map(
        (s) => s.sessionId ?? s.id ?? "",
      );
      for (const id of [ROOT_ID, SUB_ORCH_ID, CHILD_RUN_ID, CHILD_IDLE_ID, CHILD_KILLED_ID, GRANDCHILD_ID]) {
        expect(sessionIds).toContain(id);
      }
      expect(structured.tree).toBeTruthy();
      const nodeIds = collectNodeIds(structured.tree);
      for (const id of [ROOT_ID, SUB_ORCH_ID, CHILD_RUN_ID, CHILD_IDLE_ID, CHILD_KILLED_ID, GRANDCHILD_ID]) {
        expect(nodeIds).toContain(id);
      }
      expect(String(structured.panelUrl)).toContain("token=");
      expect(String(structured.panelBaseUrl)).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      expect(fs.existsSync(path.join(dataDir, PANEL_DISCOVERY_FILENAME))).toBe(true);
      const discovery = JSON.parse(fs.readFileSync(path.join(dataDir, PANEL_DISCOVERY_FILENAME), "utf8"));
      expect(discovery.service).toBe(PANEL_SERVICE_NAME);
      expect(typeof discovery.port).toBe("number");
      expect(typeof discovery.token).toBe("string");
      const baseUrl = `http://127.0.0.1:${discovery.port}`;
      expect(structured.panelBaseUrl).toBe(baseUrl);
      expect(structured.panelUrl).toBe(`${baseUrl}/?token=${encodeURIComponent(discovery.token)}`);

      const health = await fetch(`${baseUrl}/api/health`);
      expect(health.status).toBe(200);
      const healthJson = (await health.json()) as Record<string, unknown>;
      expect(healthJson.ok).toBe(true);
      expect(healthJson.service).toBe(PANEL_SERVICE_NAME);

      // The Rune bridge record lands in the isolated temp plugin-data dir, never a live Rune install.
      const bridgePath = path.join(server.guiBridgeDir, "gui-bridge.json");
      expect(fs.existsSync(bridgePath)).toBe(true);
      const bridgeJson = JSON.parse(fs.readFileSync(bridgePath, "utf8"));
      expect(bridgeJson.url).toBe(baseUrl);
      expect(bridgeJson.pid).toBe(server.child.pid);
      expect(bridgeJson.token).toBe(discovery.token);

      const unauthorized = await fetch(`${baseUrl}/api/tool`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "app_list_sessions", args: {} }),
      });
      expect(unauthorized.status).toBe(401);

      const toolResponse = await fetch(`${baseUrl}/api/tool`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${discovery.token}` },
        body: JSON.stringify({ name: "app_list_sessions", args: {} }),
      });
      expect(toolResponse.status).toBe(200);
      const toolJson = (await toolResponse.json()) as Record<string, any>;
      expect(toolJson.isError).not.toBe(true);
      const listed = (toolJson.structuredContent?.sessions ?? []) as Array<{ sessionId?: string }>;
      expect(listed.length).toBe(6);
      expect(listed.map((s) => s.sessionId)).toContain(ROOT_ID);

      const parity = await fetch(`${baseUrl}/api/tool`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-gobp-token": discovery.token },
        body: JSON.stringify({ name: "open_orchestrator_panel", args: {} }),
      });
      expect(parity.status).toBe(200);
      const parityJson = (await parity.json()) as Record<string, any>;
      expect(String(parityJson.content?.[0]?.text ?? "")).toContain(ROOT_ID);
      expect(collectNodeIds(parityJson.structuredContent?.tree)).toContain(GRANDCHILD_ID);

      const panelUrlResponse = await fetch(`${baseUrl}/api/panel-url`, {
        headers: { Authorization: `Bearer ${discovery.token}` },
      });
      expect(panelUrlResponse.status).toBe(200);
      const panelUrlJson = (await panelUrlResponse.json()) as Record<string, string>;
      expect(panelUrlJson.url).toBe(baseUrl);

      const html = await fetch(`${baseUrl}/`);
      expect(html.status).toBe(200);
      const htmlText = await html.text();
      expect(htmlText).toContain("/api/tool");
      expect(htmlText).toContain("/api/health");
      expect(String(html.headers.get("content-security-policy"))).toContain("default-src 'none'");

      const proof = await server.call("tools/call", { name: "app_get_agent_proof", arguments: { sessionId: ROOT_ID, conversationId: CHILD_RUN_ID } });
      expect(proof.timeout).toBeUndefined();
      expect(proof.result?.isError).not.toBe(true);

      server.child.stdin.end();
      const exit = await Promise.race([server.exited(), sleep(8000).then(() => null)]);
      expect(exit).toEqual({ code: 0, signal: null });
      expect(server.stderr()).not.toContain("gobp fatal");
      expect(fs.existsSync(path.join(dataDir, PANEL_DISCOVERY_FILENAME))).toBe(false);
    },
    40_000,
  );
});
