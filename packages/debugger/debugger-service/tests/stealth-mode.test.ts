// windows-hide-guard: exempt-test-fixture
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

function dispatch(base: string, verb: string, args: Record<string, unknown> = {}) {
  return post(base, "/api/reverse/dispatch", { verb, origin: "cli", args }).then((r) => r.json() as Promise<any>);
}

function queuePaused(base: string) {
  return fetch(base + "/api/step/queue?paused=1").then((r) => r.json() as Promise<any>);
}

describe("Letter D stealth mode", () => {
  test("toggle, status and persistence across restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-stealth-state-"));
    const dbPath = join(dir, "debugger.sqlite");
    let running = startTempServer(dbPath);
    try {
      const initial = (await fetch(running.url + "/api/stealth").then((r) => r.json())) as any;
      expect(initial.ok).toBe(true);
      expect(initial.stealth.enabled).toBe(false);
      expect(initial.stealth.updatedAt).toBeNull();

      const bad = await post(running.url, "/api/stealth", { enabled: "yes" });
      expect(bad.status).toBe(400);

      const enabled = await post(running.url, "/api/stealth", { enabled: true });
      expect(enabled.status).toBe(200);
      const enabledBody = (await enabled.json()) as any;
      expect(enabledBody.ok).toBe(true);
      expect(enabledBody.stealth.enabled).toBe(true);
      expect(typeof enabledBody.stealth.updatedAt).toBe("string");
      expect(enabledBody.warning).toContain("Stealth mode active");

      const statusVerb = await dispatch(running.url, "stealth.status");
      expect(statusVerb.stealth.enabled).toBe(true);

      const stepStatus = await dispatch(running.url, "status");
      expect(stepStatus.ok).toBe(true);
      expect(stepStatus.stealth.enabled).toBe(true);

      const manifest = (await fetch(running.url + "/api/automaton/agent-manifest").then((r) => r.json())) as any;
      expect(manifest.quickCommands.stealthEnable).toContain("/api/stealth");
      expect(manifest.quickCommands.stealthStatus).toContain("/api/stealth");

      running.stop();
      running = startTempServer(dbPath);
      const persisted = (await fetch(running.url + "/api/stealth").then((r) => r.json())) as any;
      expect(persisted.stealth.enabled).toBe(true);

      const disabled = await post(running.url, "/api/stealth", { enabled: false });
      const disabledBody = (await disabled.json()) as any;
      expect(disabledBody.stealth.enabled).toBe(false);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stealth gates return immediately in background while normal gates still block", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-stealth-gates-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    try {
      await post(base, "/api/stealth", { enabled: true });

      const t0 = Date.now();
      const pauseWait = await dispatch(base, "step.pauseAndWait", {
        sessionId: "stealth-a",
        toolName: "Bash",
        timeoutMs: 5000,
      });
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(pauseWait.break.status).toBe("paused");
      expect(pauseWait.background).toBe(true);
      expect(pauseWait.timedOut).toBe(false);
      expect(pauseWait.warning).toContain("Stealth mode active");
      expect(pauseWait.stealth.enabled).toBe(true);
      const queue1 = await queuePaused(base);
      expect(queue1.breaks.some((b: any) => b.breakId === pauseWait.break.breakId)).toBe(true);
      await post(base, "/api/step/resume", { breakId: pauseWait.break.breakId, resolution: "approve" });

      const t1 = Date.now();
      const harnessRes = await post(base, "/api/harnesses/debug/event", {
        harnessId: "claude-code-tui",
        sessionId: "stealth-gate",
        event: "PreToolUse",
        toolName: "Bash",
        toolInput: { command: "echo hi" },
        blocking: true,
        timeoutMs: 5000,
      });
      expect(Date.now() - t1).toBeLessThan(1000);
      const harnessBody = (await harnessRes.json()) as any;
      expect(harnessBody.ok).toBe(true);
      expect(harnessBody.stealth.enabled).toBe(true);
      expect(harnessBody.decision).toEqual({ continue: true });
      expect(harnessBody.background).toBe(true);
      expect(harnessBody.warning).toContain("Stealth mode active");
      expect(harnessBody.decision.stopReason).toBeUndefined();
      expect(harnessBody.decision.updatedInput).toBeUndefined();
      expect(harnessBody.break.status).toBe("paused");
      const queue2 = await queuePaused(base);
      expect(queue2.breaks.some((b: any) => b.sessionId === "stealth-gate")).toBe(true);
      await post(base, "/api/step/resume", { breakId: harnessBody.break.breakId, resolution: "deny" });

      const parked = await dispatch(base, "step.pause", {
        sessionId: "stealth-w",
        toolName: "Edit",
        toolInput: { file: "a.ts" },
      });
      expect(parked.background).toBe(true);
      expect(parked.warning).toContain("Stealth mode active");
      const t2 = Date.now();
      const waited = await dispatch(base, "step.wait", { breakId: parked.break.breakId, timeoutMs: 5000 });
      expect(Date.now() - t2).toBeLessThan(1000);
      expect(waited.break.status).toBe("paused");
      expect(waited.background).toBe(true);
      expect(waited.warning).toContain("Stealth mode active");
      await post(base, "/api/step/resume", { breakId: parked.break.breakId, resolution: "approve" });

      await post(base, "/api/stealth", { enabled: false });
      const pending = dispatch(base, "step.pauseAndWait", {
        sessionId: "normal-block",
        toolName: "Bash",
        timeoutMs: 5000,
      });
      let settled = false;
      pending.then(() => {
        settled = true;
      });
      await sleep(180);
      expect(settled).toBe(false);
      const queueNormal = await queuePaused(base);
      const normalBreak = queueNormal.breaks.find((b: any) => b.sessionId === "normal-block");
      expect(normalBreak).toBeTruthy();
      await post(base, "/api/step/resume", { breakId: normalBreak.breakId, resolution: "approve" });
      const normalRes = await pending;
      expect(normalRes.break.status).toBe("approved");
      expect(normalRes.background).toBeUndefined();
      expect(normalRes.warning).toBeUndefined();
      expect(normalRes.stealth.enabled).toBe(false);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bridges emit only continue:true in stealth and fail open with --stealth", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-stealth-bridges-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    const harnessBridge = join(import.meta.dir, "..", "hooks", "harness-debug-bridge.mjs");
    const legacyHook = join(import.meta.dir, "..", "hooks", "claude-reverse-hook.mjs");
    const payload = (sessionId: string) =>
      JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: sessionId,
        tool_name: "Bash",
        tool_input: { command: "echo hi" },
      });
    const runHook = async (script: string, args: string[], sessionId: string, envBase: string) => {
      const proc = Bun.spawn([process.execPath, script, ...args], {
        env: { ...process.env, DEBUGGER_BASE_URL: envBase, DEBUGGER_TOKEN_FILE: running.tokenFile },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      proc.stdin.write(payload(sessionId));
      proc.stdin.end();
      const started = Date.now();
      const out = await new Response(proc.stdout).text();
      const code = await proc.exited;
      return { out: out.trim(), code, elapsedMs: Date.now() - started };
    };
    try {
      await post(base, "/api/stealth", { enabled: true });

      const bridge = await runHook(harnessBridge, ["--harness", "claude-code-tui", "--blocking", "--timeout", "5000"], "bridge-stealth", base);
      expect(bridge.code).toBe(0);
      expect(bridge.elapsedMs).toBeLessThan(2000);
      expect(bridge.out).toBe('{"continue":true}');
      const queueA = await queuePaused(base);
      const brkA = queueA.breaks.find((b: any) => b.sessionId === "bridge-stealth");
      expect(brkA).toBeTruthy();
      await post(base, "/api/step/resume", { breakId: brkA.breakId, resolution: "deny" });

      const legacy = await runHook(legacyHook, ["--blocking", "--timeout", "5000"], "legacy-stealth", base);
      expect(legacy.code).toBe(0);
      expect(legacy.elapsedMs).toBeLessThan(2000);
      expect(legacy.out).toBe('{"continue":true}');
      const queueB = await queuePaused(base);
      const brkB = queueB.breaks.find((b: any) => b.sessionId === "legacy-stealth");
      expect(brkB).toBeTruthy();
      await post(base, "/api/step/resume", { breakId: brkB.breakId, resolution: "deny" });

      await post(base, "/api/stealth", { enabled: false });
      const offline = "http://127.0.0.1:1";
      const bridgeStealth = await runHook(
        harnessBridge,
        ["--harness", "claude-code-tui", "--stealth", "--blocking", "--timeout", "5000"],
        "bridge-offline",
        offline,
      );
      expect(bridgeStealth.code).toBe(0);
      expect(bridgeStealth.elapsedMs).toBeLessThan(4000);
      expect(bridgeStealth.out).toBe('{"continue":true}');

      const legacyStealth = await runHook(legacyHook, ["--stealth", "--blocking", "--timeout", "5000"], "legacy-offline", offline);
      expect(legacyStealth.code).toBe(0);
      expect(legacyStealth.elapsedMs).toBeLessThan(4000);
      expect(legacyStealth.out).toBe('{"continue":true}');
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
