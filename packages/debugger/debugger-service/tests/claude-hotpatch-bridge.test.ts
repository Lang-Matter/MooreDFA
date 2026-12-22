// windows-hide-guard: exempt-test-fixture
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

const HOOK_SCRIPT = join(import.meta.dir, "..", "hooks", "claude-reverse-hook.mjs");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function startTempServer(dir: string): RunningDebuggerServer {
  return startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot: join(import.meta.dir, ".."),
    dbPath: join(dir, "debugger.sqlite"),
    tokenFile: join(dir, "session-token"),
  });
}

async function runHookRaw(options: {
  baseUrl: string;
  tokenFile: string;
  args?: string[];
  rawStdin: string;
  env?: Record<string, string | undefined>;
}) {
  const proc = Bun.spawn([process.execPath, HOOK_SCRIPT, ...(options.args ?? [])], {
    windowsHide: true,
    env: {
      ...process.env,
      DO_NOT_TRACK: "1",
      CLAUDE_CODE_ENABLE_TELEMETRY: "0",
      DISABLE_TELEMETRY: "1",
      MOORE_CLAUDE_TELEMETRY: "0",
      DEBUGGER_BASE_URL: options.baseUrl,
      DEBUGGER_TOKEN_FILE: options.tokenFile,
      CLAUDE_THREAD: "",
      MOORE_THREAD: "",
      ...(options.env ?? {}),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdin.write(options.rawStdin);
  proc.stdin.end();
  const started = Date.now();
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return {
    code,
    elapsedMs: Date.now() - started,
    stdout: stdout.trim(),
    stderr: stderr.trim(),
    json: stdout.trim() ? JSON.parse(stdout.trim()) : null,
  };
}

function runHook(options: {
  baseUrl: string;
  tokenFile: string;
  args?: string[];
  payload: unknown;
  env?: Record<string, string | undefined>;
}) {
  return runHookRaw({ ...options, rawStdin: JSON.stringify(options.payload) });
}

function startHookProc(options: {
  baseUrl: string;
  tokenFile: string;
  args?: string[];
  payload: unknown;
  env?: Record<string, string | undefined>;
}) {
  const proc = Bun.spawn([process.execPath, HOOK_SCRIPT, ...(options.args ?? [])], {
    windowsHide: true,
    env: {
      ...process.env,
      DO_NOT_TRACK: "1",
      CLAUDE_CODE_ENABLE_TELEMETRY: "0",
      DISABLE_TELEMETRY: "1",
      MOORE_CLAUDE_TELEMETRY: "0",
      DEBUGGER_BASE_URL: options.baseUrl,
      DEBUGGER_TOKEN_FILE: options.tokenFile,
      CLAUDE_THREAD: "",
      MOORE_THREAD: "",
      ...(options.env ?? {}),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdin.write(JSON.stringify(options.payload));
  proc.stdin.end();
  return proc;
}

async function waitForBreak(baseUrl: string, sessionId: string, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const queue = (await fetch(`${baseUrl}/api/step/queue?paused=1`).then((r) => r.json())) as {
      breaks: Array<{ breakId: string; sessionId: string }>;
    };
    const found = queue.breaks.find((b) => b.sessionId === sessionId);
    if (found) return found;
    await sleep(40);
  }
  return null;
}

describe("Claude hot-patch reverse hook bridge", () => {
  test("stays pure ESM (.mjs) without TypeScript syntax", () => {
    const source = readFileSync(HOOK_SCRIPT, "utf8");
    const transpiler = new Bun.Transpiler({ loader: "js" });
    expect(() => transpiler.transformSync(source)).not.toThrow();
    expect(source).not.toMatch(/\binterface\s+[A-Z]/);
    expect(source).not.toMatch(/\bas\s+const\b/);
    expect(source).not.toMatch(/\btype\s+[A-Z][A-Za-z0-9_]*\s*=/);
  });

  test("maps Thread -> Session (Depth 0) -> Subagent (Depth 1..2) -> Automaton -> State via C4 tree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-claude-hotpatch-tree-"));
    const running = startTempServer(dir);
    try {
      const sStart = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        env: { CLAUDE_THREAD: "sandbox-thread" },
        payload: {
          hook_event_name: "SessionStart",
          session_id: "ses-root-01",
          cwd: "/workspace/ignored-when-env-set",
        },
      });
      expect(sStart.code).toBe(0);
      expect(sStart.json).toEqual({ continue: true });

      const sub1 = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        env: { MOORE_THREAD: "sandbox-thread" },
        payload: {
          hook_event_name: "SubagentStart",
          session_id: "ses-root-01",
          agent_id: "arch-reviewer",
        },
      });
      expect(sub1.code).toBe(0);
      expect(sub1.json).toEqual({ continue: true });

      const sub1Stop = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        env: { MOORE_THREAD: "sandbox-thread" },
        payload: {
          hook_event_name: "SubagentStop",
          session_id: "ses-root-01",
          agent_id: "arch-reviewer",
        },
      });
      expect(sub1Stop.code).toBe(0);
      expect(sub1Stop.json).toEqual({ continue: true });

      const sub2 = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "SubagentStart",
          thread: "sandbox-thread",
          parent_session_id: "ses-root-01",
          session_id: "ses-root-01",
          subagent_chain: ["arch-reviewer"],
          agent_id: "leaf-worker",
        },
      });
      expect(sub2.code).toBe(0);
      expect(sub2.json).toEqual({ continue: true });

      const postTool = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "PostToolUse",
          cwd: "C:\\sandbox\\sandbox-thread",
          session_id: "ses-root-01",
          tool_name: "Bash",
        },
      });
      expect(postTool.code).toBe(0);
      expect(postTool.json).toEqual({ continue: true });

      const stop = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        args: ["--blocking", "--timeout", "1000"],
        payload: {
          hook_event_name: "Stop",
          thread: "sandbox-thread",
          session_id: "ses-root-01",
        },
      });
      expect(stop.code).toBe(0);
      expect(stop.json).toEqual({ continue: true });

      const end = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        env: { CLAUDE_THREAD: "sandbox-thread" },
        payload: {
          hook_event_name: "SessionEnd",
          session_id: "ses-root-01",
        },
      });
      expect(end.code).toBe(0);
      expect(end.json).toEqual({ continue: true });

      const list = (await fetch(`${running.url}/api/automaton/list`).then((r) => r.json())) as {
        automatons: Array<{ automatonId: string; name: string; currentState: string; stepCount: number }>;
        active?: { automatonId: string };
        frames?: Array<{ contextJson?: { telemetry?: boolean } }>;
      };
      const rootAut = list.automatons.find((a) => a.name === "harness-session:claude-code-tui:sandbox-thread/ses-root-01");
      const sub1Aut = list.automatons.find(
        (a) => a.name === "harness-session:claude-code-tui:sandbox-thread/ses-root-01:sub:arch-reviewer",
      );
      const sub2Aut = list.automatons.find(
        (a) => a.name === "harness-session:claude-code-tui:sandbox-thread/ses-root-01:sub:arch-reviewer:sub:leaf-worker",
      );
      expect(rootAut).toBeTruthy();
      expect(rootAut?.currentState).toBe("DONE");
      expect(rootAut?.stepCount).toBe(4);
      expect(sub1Aut).toBeTruthy();
      expect(sub1Aut?.currentState).toBe("ACTIVE");
      expect(sub1Aut?.stepCount).toBe(2);
      expect(sub2Aut).toBeTruthy();
      expect(sub2Aut?.currentState).toBe("ACTIVE");
      const db = new Database(join(dir, "debugger.sqlite"), { readonly: true });
      try {
        const frameRows = db
          .query("SELECT context_json FROM automaton_step_frames WHERE automaton_id = ?1")
          .all(rootAut!.automatonId) as Array<{ context_json: string }>;
        expect(frameRows.length).toBe(4);
        expect(frameRows.every((r) => JSON.parse(r.context_json).telemetry === false)).toBe(true);
      } finally {
        db.close(false);
      }

      const treeRes = await fetch(
        `${running.url}/api/c4/tree?mode=full&nodeId=${encodeURIComponent("c4:thread:claude-code-tui:sandbox-thread")}`,
      );
      expect(treeRes.status).toBe(200);
      const tree = (await treeRes.json()) as {
        counts: { thread: number; session: number; subagent: number; automaton: number; state: number };
        root: { id: string; level: string; children: Array<{ id: string; metadata: { depth: number } }> };
      };
      expect(tree.root.id).toBe("c4:thread:claude-code-tui:sandbox-thread");
      expect(tree.root.level).toBe("thread");
      expect(tree.root.children.some((c) => c.id === "c4:session:claude-code-tui:sandbox-thread:ses-root-01" && c.metadata.depth === 0)).toBe(true);
      expect(tree.counts.subagent).toBeGreaterThanOrEqual(2);

      const sub1Node = (await fetch(
        `${running.url}/api/c4/tree?mode=full&nodeId=${encodeURIComponent("c4:subagent:claude-code-tui:sandbox-thread:ses-root-01:sub:arch-reviewer")}`,
      ).then((r) => r.json())) as {
        root: { metadata: { depth: number }; children: Array<{ id: string; level: string; metadata?: { depth?: number } }> };
      };
      expect(sub1Node.root.metadata.depth).toBe(1);
      expect(sub1Node.root.children.some((c) => c.level === "subagent" && c.metadata?.depth === 2)).toBe(true);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test("sanitizes traversal, control chars, separators, prototype keys, and unmapped events; caps depth", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-claude-hotpatch-sanitize-"));
    const running = startTempServer(dir);
    try {
      await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        env: { CLAUDE_THREAD: "   ", MOORE_THREAD: "moore-winner" },
        payload: {
          hook_event_name: "SessionStart",
          thread: "payload-loser",
          cwd: "/tmp/cwd-loser",
          session_id: "ses-ws",
        },
      });
      await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        env: { CLAUDE_THREAD: "env-winner", MOORE_THREAD: "moore-loser" },
        payload: {
          hook_event_name: "SessionStart",
          thread: "payload-loser",
          cwd: "/tmp/cwd-loser",
          session_id: "ses-prec",
        },
      });
      await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "SessionStart",
          thread: "__proto__",
          parent_session_id: "__proto__",
          session_id: "constructor",
          agent_id: "prototype",
        },
      });
      await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "SubagentStart",
          thread: "../../etc/passwd\x00\n",
          parent_session_id: "root:sub:spoof",
          session_id: "child/../x",
        },
      });
      await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "SubagentStart",
          thread: "cap-thread",
          session_id: "ses-cap",
          subagent_chain: Array.from({ length: 30 }, (_, i) => `s${i}`),
        },
      });
      await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "SessionStart",
          cwd: "C:\\sandbox\\win-proj\\",
          session_id: "ses-cwd",
        },
      });
      // Prototype / unmapped hook event must NOT create/step an automaton
      await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "constructor",
          thread: "ignored-thread",
          session_id: "ignored-ses",
        },
      });
      await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "Notification",
          thread: "ignored-thread",
          session_id: "ignored-ses",
        },
      });

      const list = (await fetch(`${running.url}/api/automaton/list`).then((r) => r.json())) as {
        automatons: Array<{ name: string }>;
      };
      const names = list.automatons.map((a) => a.name);
      expect(names).toContain("harness-session:claude-code-tui:moore-winner/ses-ws");
      expect(names).toContain("harness-session:claude-code-tui:env-winner/ses-prec");
      expect(names).toContain("harness-session:claude-code-tui:default/claude-cli");
      expect(names).toContain("harness-session:claude-code-tui:win-proj/ses-cwd");
      expect(names.some((n) => n.includes("ignored-thread"))).toBe(false);
      expect(names.some((n) => n.includes("__proto__") || n.includes("constructor") || n.includes("prototype"))).toBe(false);
      expect(names.some((n) => n.includes("..") || n.includes("\x00") || n.includes("\n"))).toBe(false);
      expect(names).toContain("harness-session:claude-code-tui:etc-passwd/root-sub-spoof:sub:child-x");
      const capped = names.find((n) => n.includes("cap-thread/ses-cap"));
      expect(capped).toBeTruthy();
      expect(capped!.split(":sub:").length - 1).toBe(16);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test("UserPromptSubmit forwards mixed-case start-of-prompt /Breakpoint rules and ignores mid-sentence commands", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-claude-hotpatch-bp-"));
    const running = startTempServer(dir);
    try {
      const okRes = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "UserPromptSubmit",
          thread: "bp-thread",
          session_id: "bp-ses",
          prompt: "/Breakpoint pause Bash hotpatch test",
        },
      });
      expect(okRes.code).toBe(0);
      expect(okRes.json).toEqual({ continue: true });

      await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "UserPromptSubmit",
          thread: "bp-thread",
          session_id: "bp-ses",
          prompt: "please ignore /breakpoint deny Write mid sentence",
        },
      });

      const rules = (await fetch(`${running.url}/api/breakpoints`).then((r) => r.json())) as {
        rules: Array<{ toolPattern: string; action: string; source: string }>;
      };
      expect(rules.rules.some((r) => r.toolPattern === "^Bash$" && r.action === "pause" && r.source === "slash")).toBe(true);
      expect(rules.rules.some((r) => r.toolPattern === "^Write$")).toBe(false);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test("PreToolUse --blocking supports approve, mutate, deny, redacts note token, and fails closed on bad stdin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-claude-hotpatch-gate-"));
    const running = startTempServer(dir);
    const activeProcs: Array<ReturnType<typeof Bun.spawn>> = [];
    const spawnTracked = (opts: Parameters<typeof startHookProc>[0]) => {
      const proc = startHookProc(opts);
      activeProcs.push(proc);
      return proc;
    };
    try {
      const secretToken = readFileSync(running.tokenFile, "utf8").trim();
      const resolveBreak = async (breakId: string, body: Record<string, unknown>) => {
        const res = await fetch(`${running.url}/api/step/resume`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({ breakId, ...body }),
        });
        expect(res.status).toBe(200);
      };

      const emptyStdin = await runHookRaw({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        args: ["--blocking", "--timeout", "1000"],
        rawStdin: "",
      });
      expect(emptyStdin.code).toBe(0);
      expect(emptyStdin.json.continue).toBe(false);
      expect(emptyStdin.json.stopReason).toContain("Empty hook stdin");

      const badStdin = await runHookRaw({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        args: ["--blocking", "--timeout", "1000"],
        rawStdin: "{bad json",
      });
      expect(badStdin.code).toBe(0);
      expect(badStdin.json.continue).toBe(false);
      expect(badStdin.json.stopReason).toContain("Malformed hook JSON");

      const nonBlocking = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        payload: {
          hook_event_name: "PreToolUse",
          thread: "gate-thread",
          session_id: "nb-ses",
          tool_name: "Read",
          tool_input: { file_path: "README.md" },
        },
      });
      expect(nonBlocking.code).toBe(0);
      expect(nonBlocking.json).toEqual({ continue: true });
      const nbBreak = await waitForBreak(running.url, "nb-ses");
      expect(nbBreak).toBeTruthy();
      await resolveBreak(nbBreak!.breakId, { resolution: "approve" });

      const approveProc = spawnTracked({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        args: ["--blocking", "--timeout", "5000"],
        payload: {
          hook_event_name: "PreToolUse",
          thread: "gate-thread",
          session_id: "approve-ses",
          tool_name: "Bash",
          tool_input: { command: "echo ok" },
        },
      });
      const approveBreak = await waitForBreak(running.url, "approve-ses");
      expect(approveBreak).toBeTruthy();
      await resolveBreak(approveBreak!.breakId, { resolution: "approve" });
      const approveOut = JSON.parse((await new Response(approveProc.stdout).text()).trim());
      expect(await approveProc.exited).toBe(0);
      expect(approveOut).toEqual({ continue: true, breakId: approveBreak!.breakId });

      const mutateProc = spawnTracked({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        args: ["--blocking", "--timeout", "5000"],
        payload: {
          hook_event_name: "PreToolUse",
          thread: "gate-thread",
          session_id: "mutate-ses",
          tool_name: "Bash",
          tool_input: { command: "echo unsafe" },
        },
      });
      const mutateBreak = await waitForBreak(running.url, "mutate-ses");
      expect(mutateBreak).toBeTruthy();
      await resolveBreak(mutateBreak!.breakId, {
        resolution: "mutate",
        mutatedInput: { command: "echo safe" },
      });
      const mutateOut = JSON.parse((await new Response(mutateProc.stdout).text()).trim());
      expect(await mutateProc.exited).toBe(0);
      expect(mutateOut.continue).toBe(true);
      expect(mutateOut.breakId).toBe(mutateBreak!.breakId);
      expect(mutateOut.updatedInput).toEqual({ command: "echo safe" });

      const denyProc = spawnTracked({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        args: ["--blocking", "--timeout", "5000"],
        payload: {
          hook_event_name: "PreToolUse",
          thread: "gate-thread",
          session_id: "deny-ses",
          tool_name: "Bash",
          tool_input: { command: "rm -rf /" },
        },
      });
      const denyBreak = await waitForBreak(running.url, "deny-ses");
      expect(denyBreak).toBeTruthy();
      await resolveBreak(denyBreak!.breakId, {
        resolution: "deny",
        note: `blocked Bearer ${secretToken.toUpperCase()}`,
      });
      const denyOutRaw = (await new Response(denyProc.stdout).text()).trim();
      const denyOut = JSON.parse(denyOutRaw);
      expect(await denyProc.exited).toBe(0);
      expect(denyOut.continue).toBe(false);
      expect(denyOut.breakId).toBe(denyBreak!.breakId);
      expect(denyOutRaw.toLowerCase()).not.toContain(secretToken.toLowerCase());
      expect(denyOut.stopReason).toContain("[REDACTED]");

      const timedOut = await runHook({
        baseUrl: running.url,
        tokenFile: running.tokenFile,
        args: ["--blocking", "--timeout", "120"],
        payload: {
          hook_event_name: "PreToolUse",
          thread: "gate-thread",
          session_id: "timeout-ses",
          tool_name: "Bash",
        },
      });
      expect(timedOut.code).toBe(0);
      expect(timedOut.json.continue).toBe(false);
      expect(timedOut.json.stopReason).toContain("timeout");
    } finally {
      for (const proc of activeProcs) {
        try {
          proc.kill();
        } catch {}
      }
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test("fails closed fast on HTTP 403, unreachable daemon, and non-loopback baseUrl without leaking tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-claude-hotpatch-403-"));
    const tokenFile = join(dir, "session-token");
    const secretToken = "unit-test-bearer-secret-0123456789abcdef";
    await Bun.write(tokenFile, secretToken);

    const stub = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const auth = req.headers.get("authorization") || "";
        return new Response(JSON.stringify({ ok: false, error: `Forbidden ${auth}` }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const stubUrl = `http://127.0.0.1:${stub.port}`;
    try {
      const blocked = await runHook({
        baseUrl: stubUrl,
        tokenFile,
        args: ["--blocking", "--timeout", "2000"],
        payload: {
          hook_event_name: "PreToolUse",
          thread: "sec-thread",
          session_id: "sec-ses",
          tool_name: "Bash",
        },
      });
      expect(blocked.code).toBe(0);
      expect(blocked.json).toEqual({
        continue: false,
        stopReason: "Debugger HTTP 403 (fail-closed)",
      });
      expect(blocked.stdout).not.toContain(secretToken);
      expect(blocked.stderr).not.toContain(secretToken);

      const stopNonBlock = await runHook({
        baseUrl: stubUrl,
        tokenFile,
        args: ["--blocking", "--timeout", "2000"],
        payload: {
          hook_event_name: "Stop",
          thread: "sec-thread",
          session_id: "sec-ses",
        },
      });
      expect(stopNonBlock.code).toBe(0);
      expect(stopNonBlock.json).toEqual({ continue: true });
      expect(stopNonBlock.stdout).not.toContain(secretToken);
      expect(stopNonBlock.stderr).not.toContain(secretToken);

      const stopActive = await runHook({
        baseUrl: stubUrl,
        tokenFile,
        args: ["--blocking", "--block-stop", "--timeout", "2000"],
        payload: {
          hook_event_name: "Stop",
          stop_hook_active: true,
          thread: "sec-thread",
          session_id: "sec-ses",
        },
      });
      expect(stopActive.code).toBe(0);
      expect(stopActive.json).toEqual({ continue: true });

      const stopExplicitBlock = await runHook({
        baseUrl: stubUrl,
        tokenFile,
        args: ["--blocking", "--block-stop", "--timeout", "2000"],
        payload: {
          hook_event_name: "Stop",
          thread: "sec-thread",
          session_id: "sec-ses",
        },
      });
      expect(stopExplicitBlock.code).toBe(0);
      expect(stopExplicitBlock.json.continue).toBe(false);
      expect(stopExplicitBlock.json.stopReason).toContain("403");
      expect(stopExplicitBlock.stdout).not.toContain(secretToken);
      expect(stopExplicitBlock.stderr).not.toContain(secretToken);

      const offline = await runHook({
        baseUrl: "http://127.0.0.1:1",
        tokenFile,
        args: ["--blocking", "--timeout", "10000"],
        payload: {
          hook_event_name: "PreToolUse",
          thread: "off-thread",
          session_id: "off-ses",
          tool_name: "Bash",
        },
      });
      expect(offline.code).toBe(0);
      expect(offline.elapsedMs).toBeLessThan(3500);
      expect(offline.json).toEqual({ continue: false, stopReason: "Debugger unreachable (fail-closed)" });

      const remoteRejected = await runHook({
        baseUrl: "https://example.invalid:4129",
        tokenFile,
        args: ["--blocking", "--timeout", "2000"],
        payload: {
          hook_event_name: "PreToolUse",
          thread: "sec-thread",
          session_id: "sec-ses",
          tool_name: "Bash",
        },
      });
      expect(remoteRejected.code).toBe(0);
      expect(remoteRejected.json.continue).toBe(false);
      expect(remoteRejected.json.stopReason).toContain("loopback");
      expect(remoteRejected.stdout).not.toContain(secretToken);
      expect(remoteRejected.stderr).not.toContain(secretToken);
    } finally {
      stub.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
