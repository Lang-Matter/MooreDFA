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

function slashCommand(base: string, command: string) {
  return post(base, "/api/breakpoints/command", { command }).then((r) => r.json() as Promise<any>);
}

function queuePaused(base: string) {
  return fetch(base + "/api/step/queue?paused=1").then((r) => r.json() as Promise<any>);
}

describe("Letter C (second) slash breakpoints", () => {
  test("parses /breakpoint commands, exposes HTTP command route, reverse verb, and clears slash rules", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-slash-parse-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    try {
      const added = await slashCommand(base, "/breakpoint Bash pause before shell");
      expect(added.ok).toBe(true);
      expect(added.handled).toBe(1);
      expect(added.results[0].kind).toBe("add");
      expect(added.results[0].rule.toolPattern).toBe("^Bash$");
      expect(added.results[0].rule.action).toBe("pause");
      expect(added.results[0].rule.source).toBe("slash");
      expect(added.results[0].rule.reason).toContain("before shell");

      const list = await slashCommand(base, "/breakpoint list");
      expect(list.ok).toBe(true);
      expect(list.results[0].kind).toBe("list");
      expect(list.rules.length).toBe(1);

      const defaultRule = await slashCommand(base, "/break");
      expect(defaultRule.results[0].rule.toolPattern).toBe(".*");

      const deny = await slashCommand(base, "/breakpoint deny Write halt write");
      expect(deny.results[0].rule.toolPattern).toBe("^Write$");
      expect(deny.results[0].rule.action).toBe("deny");

      const mutate = await slashCommand(base, "/breakpoint mutate Edit {\"file\":\"safe.ts\"} rewrite target");
      expect(mutate.handled).toBe(0);
      expect(mutate.results[0].kind).toBe("ignored");
      expect(mutate.results[0].message).toContain("mutate");
      expect(mutate.rules.some((r: any) => r.action === "mutate")).toBe(false);

      const promptAdd = await post(base, "/api/breakpoints/command", {
        prompt: "please run this\n/breakpoints pause Read note read\nthanks",
      }).then((r) => r.json() as Promise<any>);
      expect(promptAdd.ok).toBe(true);
      expect(promptAdd.results[0].rule.toolPattern).toBe("^Read$");

      const bad = await slashCommand(base, "/breakpoint pause [");
      expect(bad.handled).toBe(0);
      expect(bad.results[0].kind).toBe("ignored");

      const none = await post(base, "/api/breakpoints/command", { command: "hello" });
      expect(none.status).toBe(400);

      const verb = await post(base, "/api/reverse/dispatch", {
        verb: "breakpoint.slash",
        origin: "cli",
        args: { command: "/breakpoint Allow Grep" },
      }).then((r) => r.json() as Promise<any>);
      expect(verb.ok).toBe(true);
      expect(verb.slash.results[0].rule.toolPattern).toBe("^Grep$");
      expect(verb.stealth.enabled).toBe(false);

      const cleared = await slashCommand(base, "/breakpoint clear");
      expect(cleared.results[0].kind).toBe("clear");
      expect(cleared.results[0].removed).toBe(5);
      expect(cleared.rules.length).toBe(0);

      const manual = await post(base, "/api/breakpoints", {
        toolPattern: "^Bash$",
        action: "pause",
        reason: "manual",
      }).then((r) => r.json() as Promise<any>);
      expect(manual.ok).toBe(true);
      await slashCommand(base, "/breakpoint clear");
      const remaining = await fetch(base + "/api/breakpoints").then((r) => r.json() as Promise<any>);
      expect(remaining.rules.length).toBe(1);

      const manualMutate = await post(base, "/api/breakpoints", {
        toolPattern: "^Edit$",
        action: "mutate",
        mutatedInput: { file: "safe.ts" },
        reason: "explicit api mutate",
      });
      expect(manualMutate.status).toBe(201);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("slash rules gate harness events with pause/deny/mutate and continue in background with warning in stealth", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-slash-gate-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    try {
      await slashCommand(base, "/breakpoint pause Write note write");
      const parkedRes = await post(base, "/api/harnesses/debug/event", {
        harnessId: "claude-code-tui",
        sessionId: "slash-s1",
        event: "PreToolUse",
        toolName: "Write",
        toolInput: { file: "a.ts" },
        blocking: false,
      });
      const parkedBody = (await parkedRes.json()) as any;
      expect(parkedBody.ok).toBe(true);
      expect(parkedBody.rule.toolPattern).toBe("^Write$");
      expect(parkedBody.decision.continue).toBe(true);
      expect(parkedBody.decision.ruleId).toBe(parkedBody.rule.ruleId);
      expect(parkedBody.break.status).toBe("paused");
      const queue1 = await queuePaused(base);
      expect(queue1.breaks.some((b: any) => b.breakId === parkedBody.break.breakId)).toBe(true);
      await post(base, "/api/step/resume", { breakId: parkedBody.break.breakId, resolution: "approve" });
      await slashCommand(base, "/breakpoint clear");

      await slashCommand(base, "/breakpoint deny Bash stop shell");
      const denyRes = await post(base, "/api/harnesses/debug/event", {
        harnessId: "claude-code-tui",
        sessionId: "slash-s2",
        event: "PreToolUse",
        toolName: "Bash",
        toolInput: { command: "rm -rf" },
        blocking: true,
      });
      const denyBody = (await denyRes.json()) as any;
      expect(denyBody.decision.continue).toBe(false);
      expect(denyBody.decision.stopReason).toContain(denyBody.rule.ruleId);
      expect(denyBody.decision.ruleId).toBe(denyBody.rule.ruleId);
      await slashCommand(base, "/breakpoint clear");

      const slashMutate = await slashCommand(base, "/breakpoint mutate Edit {\"file\":\"safe.ts\"} rewrite");
      expect(slashMutate.handled).toBe(0);
      expect(slashMutate.results[0].kind).toBe("ignored");
      const apiMutate = await post(base, "/api/breakpoints", {
        toolPattern: "^Edit$",
        action: "mutate",
        mutatedInput: { file: "safe.ts" },
        reason: "explicit api mutate",
      });
      expect(apiMutate.status).toBe(201);
      const mutateRes = await post(base, "/api/harnesses/debug/event", {
        harnessId: "claude-code-tui",
        sessionId: "slash-s3",
        event: "PreToolUse",
        toolName: "Edit",
        toolInput: { file: "unsafe.ts", line: 1 },
        blocking: true,
      });
      const mutateBody = (await mutateRes.json()) as any;
      expect(mutateBody.decision.continue).toBe(true);
      expect(mutateBody.decision.updatedInput.file).toBe("safe.ts");
      expect(mutateBody.decision.updatedInput.line).toBe(1);

      await post(base, "/api/stealth", { enabled: true });
      await slashCommand(base, "/breakpoint pause Read note read");
      const t0 = Date.now();
      const stealthRes = await post(base, "/api/harnesses/debug/event", {
        harnessId: "claude-code-tui",
        sessionId: "slash-s4",
        event: "PreToolUse",
        toolName: "Read",
        toolInput: { file: "secret.txt" },
        blocking: true,
        timeoutMs: 5000,
      });
      const stealthBody = (await stealthRes.json()) as any;
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(stealthBody.stealth.enabled).toBe(true);
      expect(stealthBody.decision).toEqual({ continue: true });
      expect(stealthBody.background).toBe(true);
      expect(stealthBody.warning).toContain("Stealth mode active");
      expect(stealthBody.break.status).toBe("paused");
      await post(base, "/api/step/resume", { breakId: stealthBody.break.breakId, resolution: "deny" });
      await post(base, "/api/stealth", { enabled: false });
      await slashCommand(base, "/breakpoint clear");
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bridges register slash commands from prompts and blocking gates honor the rule", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-slash-bridge-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    const harnessBridge = join(import.meta.dir, "..", "hooks", "harness-debug-bridge.mjs");
    const legacyHook = join(import.meta.dir, "..", "hooks", "claude-reverse-hook.mjs");
    const spawnHook = (script: string, args: string[], payload: unknown) => {
      const proc = Bun.spawn([process.execPath, script, ...args], {
        env: { ...process.env, DEBUGGER_BASE_URL: base, DEBUGGER_TOKEN_FILE: running.tokenFile },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      proc.stdin.write(JSON.stringify(payload));
      proc.stdin.end();
      return proc;
    };
    try {
      const promptProc = spawnHook(harnessBridge, ["--harness", "claude-code-tui"], {
        hook_event_name: "UserPromptSubmit",
        session_id: "slash-bridge",
        prompt: "/breakpoint Bash pause bridge rule",
      });
      const promptOut = (await new Response(promptProc.stdout).text()).trim();
      expect(await promptProc.exited).toBe(0);
      expect(promptOut).toBe('{"continue":true}');
      const rules = (await fetch(base + "/api/breakpoints").then((r) => r.json())) as any;
      expect(rules.rules.some((r: any) => r.toolPattern === "^Bash$" && r.source === "slash")).toBe(true);

      const legacyProc = spawnHook(legacyHook, [], {
        hook_event_name: "UserPromptSubmit",
        session_id: "slash-legacy",
        prompt: "/breakpoint Read pause legacy rule",
      });
      expect(await legacyProc.exited).toBe(0);
      const rules2 = (await fetch(base + "/api/breakpoints").then((r) => r.json())) as any;
      expect(rules2.rules.some((r: any) => r.toolPattern === "^Read$" && r.source === "slash")).toBe(true);

      const gateProc = spawnHook(harnessBridge, ["--harness", "claude-code-tui", "--blocking", "--timeout", "5000"], {
        hook_event_name: "PreToolUse",
        session_id: "slash-gate",
        tool_name: "Bash",
        tool_input: { command: "echo hi" },
      });
      const gateOutPromise = new Response(gateProc.stdout).text();
      let resolved = false;
      let gateOut = "";
      for (let i = 0; i < 30; i++) {
        await sleep(100);
        const queue = await queuePaused(base);
        const brk = queue.breaks.find((b: any) => b.sessionId === "slash-gate");
        if (brk) {
          await post(base, "/api/step/resume", { breakId: brk.breakId, resolution: "approve" });
          resolved = true;
          break;
        }
      }
      gateOut = (await gateOutPromise).trim();
      expect(await gateProc.exited).toBe(0);
      expect(resolved).toBe(true);
      const decision = JSON.parse(gateOut);
      expect(decision.continue).toBe(true);
      expect(decision.ruleId).toBeTruthy();
      expect(decision.breakId).toBeTruthy();
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
