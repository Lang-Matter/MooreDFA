// windows-hide-guard: exempt-test-fixture
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

let currentAuthHeaders: Record<string, string> = {};

function startTempServer(dbPath: string): RunningDebuggerServer {
  const running = startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot: join(import.meta.dir, ".."),
    dbPath,
  });
  currentAuthHeaders = { ...running.authHeaders };
  return running;
}

function post(base: string, path: string, body: unknown) {
  return fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...currentAuthHeaders },
    body: JSON.stringify(body),
  });
}

const BASE_DEFINITION = {
  name: "Structured Moore Machine",
  machineKind: "moore",
  states: [
    { id: "Q1", kind: "initial", output: "0" },
    { id: "Q2", kind: "normal", output: "0" },
    { id: "Q3", kind: "accept", output: "1" },
  ],
  transitions: [
    { from: "Q1", to: "Q2", event: "start" },
    { from: "Q2", to: "Q3", event: "complete" },
  ],
};

describe("Letter G C4 levels + minimal MCP", () => {
  test("builds the C4 hierarchy, navigates 1:1 up/down with concept swaps, and serves C4 through the minimal MCP server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-c4-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    const mcpScript = join(import.meta.dir, "..", "hooks", "moore-c4-mcp.mjs");
    try {
      const compiled = await post(base, "/api/automaton/compile-definition", BASE_DEFINITION).then((r) => r.json() as Promise<any>);
      const baseAutomatonId = compiled.automaton.automatonId as string;
      await post(base, "/api/reverse/dispatch", { verb: "step", origin: "cli", args: { automatonId: baseAutomatonId, event: "start" } });
      const attached = await post(base, "/api/harnesses/debug/attach", {
        harnessId: "claude-code-tui",
        sessionId: "c4-session",
      }).then((r) => r.json() as Promise<any>);
      expect(attached.ok).toBe(true);
      const sessionAutomatonId = attached.automatonId as string;
      const initialState = attached.automaton.currentState as string;

      const levelsRes = await fetch(base + "/api/c4/levels").then((r) => r.json() as Promise<any>);
      expect(levelsRes.ok).toBe(true);
      expect(levelsRes.levels.map((l: any) => l.id)).toEqual(["context", "harness", "session", "automaton", "state"]);
      expect(levelsRes.levels.map((l: any) => l.order)).toEqual([0, 1, 2, 3, 4]);
      expect(levelsRes.levels[0].up).toBeNull();
      expect(levelsRes.levels[4].down).toBeNull();
      for (const level of levelsRes.levels) {
        expect(level.c4).toBeTruthy();
        expect(level.concept).toBeTruthy();
        expect(level.harnessEquivalent).toBeTruthy();
        expect(level.c4Equivalent).toBeTruthy();
      }

      const treeRes = await fetch(base + "/api/c4/tree").then((r) => r.json() as Promise<any>);
      expect(treeRes.ok).toBe(true);
      expect(treeRes.root.id).toBe("c4:root");
      expect(treeRes.counts.context).toBeGreaterThanOrEqual(8);
      expect(treeRes.counts.harness).toBeGreaterThanOrEqual(10);
      expect(treeRes.counts.session).toBeGreaterThanOrEqual(2);
      expect(treeRes.counts.automaton).toBeGreaterThanOrEqual(2);
      expect(treeRes.counts.state).toBeGreaterThanOrEqual(6);
      const contextIds = treeRes.root.children.map((c: any) => c.id);
      expect(contextIds).toContain("c4:context:claude");
      expect(contextIds).toContain("c4:context:openclaw");
      expect(contextIds).toContain("c4:context:hermes");
      const openclaw = treeRes.root.children.find((c: any) => c.id === "c4:context:openclaw");
      expect(openclaw.kind).toBe("extension-slot");
      expect(openclaw.metadata.connected).toBe(false);

      const sessionNodeId = `c4:session:claude-code-tui:c4-session`;
      const automatonNodeId = `c4:automaton:${sessionAutomatonId}`;
      const stateNodeId = `c4:state:${sessionAutomatonId}:${initialState}`;
      const focused = await fetch(base + `/api/c4/tree?nodeId=${encodeURIComponent(sessionNodeId)}`).then((r) => r.json() as Promise<any>);
      expect(focused.ok).toBe(true);
      expect(focused.root.level).toBe("session");
      expect(focused.root.children.some((child: any) => child.id === automatonNodeId)).toBe(true);

      const downToHarness = await post(base, "/api/c4/navigate", {
        nodeId: "c4:context:claude",
        direction: "down",
        childId: "c4:harness:claude-code-tui",
      }).then((r) => r.json() as Promise<any>);
      expect(downToHarness.ok).toBe(true);
      expect(downToHarness.moved).toBe(true);
      expect(downToHarness.node.level).toBe("harness");
      expect(downToHarness.conceptSwap.from.level).toBe("context");
      expect(downToHarness.conceptSwap.to.level).toBe("harness");
      expect(downToHarness.path.map((n: any) => n.id)).toEqual(["c4:context:claude", "c4:harness:claude-code-tui"]);

      const downToSession = await post(base, "/api/reverse/dispatch", {
        verb: "c4.navigate",
        origin: "cli",
        args: { nodeId: "c4:harness:claude-code-tui", direction: "down", childId: sessionNodeId },
      }).then((r) => r.json() as Promise<any>);
      expect(downToSession.ok).toBe(true);
      expect(downToSession.node.level).toBe("session");
      expect(downToSession.path.map((n: any) => n.level)).toEqual(["context", "harness", "session"]);

      const downToAutomaton = await post(base, "/api/c4/navigate", {
        nodeId: sessionNodeId,
        direction: "down",
        childId: automatonNodeId,
      }).then((r) => r.json() as Promise<any>);
      expect(downToAutomaton.node.level).toBe("automaton");
      expect(downToAutomaton.node.metadata.automatonId).toBe(sessionAutomatonId);

      const downToState = await post(base, "/api/c4/navigate", {
        nodeId: automatonNodeId,
        direction: "down",
        childId: stateNodeId,
      }).then((r) => r.json() as Promise<any>);
      expect(downToState.node.level).toBe("state");
      expect(downToState.node.state).toBe(initialState);
      expect(downToState.node.metadata.current).toBe(true);

      const noDeeper = await post(base, "/api/c4/navigate", {
        nodeId: stateNodeId,
        direction: "down",
      }).then((r) => r.json() as Promise<any>);
      expect(noDeeper.moved).toBe(false);
      expect(noDeeper.node.id).toBe(stateNodeId);

      const upToAutomaton = await post(base, "/api/c4/navigate", {
        nodeId: stateNodeId,
        direction: "up",
      }).then((r) => r.json() as Promise<any>);
      expect(upToAutomaton.moved).toBe(true);
      expect(upToAutomaton.node.id).toBe(automatonNodeId);
      expect(upToAutomaton.conceptSwap.to.level).toBe("automaton");

      const topNoUp = await post(base, "/api/c4/navigate", {
        nodeId: "c4:context:claude",
        direction: "up",
      }).then((r) => r.json() as Promise<any>);
      expect(topNoUp.moved).toBe(false);
      expect(topNoUp.node.id).toBe("c4:context:claude");

      const badDirection = await post(base, "/api/c4/navigate", { nodeId: automatonNodeId, direction: "sideways" });
      expect(badDirection.status).toBe(400);
      const missingNode = await post(base, "/api/c4/navigate", { nodeId: "c4:missing", direction: "up" });
      expect(missingNode.status).toBe(400);

      const messages = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "moore_c4_levels", arguments: {} } },
        { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "moore_c4_navigate", arguments: { nodeId: automatonNodeId, direction: "up" } } },
        { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "moore_reverse_dispatch", arguments: { verb: "c4.levels", args: {} } } },
      ];
      const proc = Bun.spawn([process.execPath, mcpScript], {
        env: { ...process.env, DEBUGGER_BASE_URL: base, DEBUGGER_TOKEN_FILE: running.tokenFile },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      for (const message of messages) {
        proc.stdin.write(JSON.stringify(message) + "\n");
      }
      proc.stdin.end();
      const stdout = await new Response(proc.stdout).text();
      await proc.exited;
      const responses = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const byId = new Map(responses.map((r: any) => [r.id, r]));
      const init = byId.get(1);
      expect(init.result.serverInfo.name).toBe("moore-c4");
      expect(init.result.capabilities.tools).toBeTruthy();
      const tools = byId.get(2).result.tools.map((t: any) => t.name);
      expect(tools).toContain("moore_c4_levels");
      expect(tools).toContain("moore_c4_tree");
      expect(tools).toContain("moore_c4_navigate");
      expect(tools).toContain("moore_hook_event");
      expect(tools).toContain("moore_reverse_dispatch");

      const levelsText = byId.get(3).result.content[0].text;
      const levelsPayload = JSON.parse(levelsText);
      expect(levelsPayload.levels.length).toBe(5);
      const navigateText = byId.get(4).result.content[0].text;
      const navigatePayload = JSON.parse(navigateText);
      expect(navigatePayload.node.id).toBe(sessionNodeId);
      const dispatchText = byId.get(5).result.content[0].text;
      const dispatchPayload = JSON.parse(dispatchText);
      expect(dispatchPayload.ok).toBe(true);
      expect(dispatchPayload.levels.length).toBe(5);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25000);
});
