import { describe, expect, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { classifyPathSecurity, matchPathPattern } from "../../../core-model/src/permission-evaluator.ts";
import { repairOrphanedToolResults } from "../../../core-model/src/tool-pair-guard.ts";
import { compileColangToSm, MAX_COLANG_BYTES, MAX_EPOCH_STEPS, stepSmEpochs } from "../../../colang/src/index.ts";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import {
  EvalRunnerBridge,
  EvalRunnerValidationError,
  resolveEvalsRepo,
} from "../src/eval-runner-bridge.ts";
import { clearHarnessProbeCache, probeAllHarnesses, runCommandBounded } from "../src/harness-prober.ts";
import { PiTelemetryEmitter } from "../src/pi-telemetry.ts";

const SERVICE_DIR = resolve(import.meta.dir, "..");
const BRIDGE_SCRIPT = join(SERVICE_DIR, "hooks", "harness-debug-bridge.mjs");

function removeTempDir(dir: string): void {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if ((code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY") && attempt < 3) {
        Bun.sleepSync(50 * (attempt + 1));
        continue;
      }
      if (code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY") return;
      throw error;
    }
  }
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function startTempServer(dir: string, gobpDataDir?: string): RunningDebuggerServer {
  return startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot: SERVICE_DIR,
    dbPath: join(dir, "debugger.sqlite"),
    ...(gobpDataDir ? { gobpDataDir } : {}),
  });
}

async function getUnusedLoopbackPort(): Promise<number> {
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response("ok"),
  });
  const port = srv.port!;
  srv.stop(true);
  return port;
}

function splitChunkedUtf8Ndjson(chunks: Uint8Array[]): string[] {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let buffer = "";
  const lines: string[] = [];
  for (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      lines.push(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.length > 0) lines.push(buffer);
  return lines;
}

function runBridge(
  stdin: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs = 5000,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [BRIDGE_SCRIPT, ...args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
    }, timeoutMs);
    child.stdout?.on("data", (d) => (stdout += d.toString()));
    child.stderr?.on("data", (d) => (stderr += d.toString()));
    child.once("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ exitCode: code, stdout, stderr });
    });
    child.stdin?.end(stdin, "utf8");
  });
}

function mockSpawnResult(stdout: string, exitCode = 0, stderr = "") {
  const enc = new TextEncoder();
  return {
    pid: 0,
    stdin: null,
    stdout: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(stdout));
        c.close();
      },
    }),
    stderr: new ReadableStream<Uint8Array>({
      start(c) {
        if (stderr) c.enqueue(enc.encode(stderr));
        c.close();
      },
    }),
    exited: Promise.resolve(exitCode),
    kill() {},
    unref() {},
  };
}

describe("QA edge-case mocks: NDJSON stream & ClaudeStepDebugger", () => {
  test("parses split multi-byte UTF-8 chunks, CRLF, trailing whitespace, and EOF without newline", () => {
    const rawStream =
      `${JSON.stringify({ type: "system", note: "héllo 日本語 🚀" })}\r\n` +
      `   \n` +
      `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "ok" }] } })}`;
    const bytes = new TextEncoder().encode(rawStream);
    // Split at every 3 bytes to guarantee multi-byte UTF-8 characters are cut mid-sequence.
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 3) {
      chunks.push(bytes.subarray(i, i + 3));
    }
    const lines = splitChunkedUtf8Ndjson(chunks);
    const dbg = new ClaudeStepDebugger(":memory:");
    try {
      const res = dbg.ingestNdjsonStream("sess-utf8", lines);
      expect(res.spansIngested).toBe(2);
      const spans = dbg.listSpans("sess-utf8", 10);
      const sys = spans.find((s) => s.kind === "session");
      expect(sys?.payload.note).toBe("héllo 日本語 🚀");
    } finally {
      dbg.close();
    }
  });

  test("skips malformed frames, non-object JSON, non-strings, oversized lines, and malformed control_request", () => {
    const dbg = new ClaudeStepDebugger(":memory:");
    try {
      dbg.addRule({ toolPattern: ".*", action: "deny", reason: "catch-all" });
      const oversized = JSON.stringify({ type: "assistant", text: "a".repeat(1_050_000) });
      const res = dbg.ingestNdjsonStream("sess-dirty", [
        "",
        "   ",
        "NOT JSON AT ALL",
        '{"unterminated":',
        "null",
        "42",
        "true",
        '"just a string"',
        "[1, 2, 3]",
        123 as unknown as string,
        null as unknown as string,
        {} as unknown as string,
        oversized,
        JSON.stringify({ type: "control_request", request_id: "r-no-tool", request: { subtype: "can_use_tool" } }),
        JSON.stringify({ type: "control_request", request: { subtype: "can_use_tool", tool_name: "Bash" } }),
        JSON.stringify({ type: "tool_use", name: { bad: 1 }, input: {} }),
        JSON.stringify({ type: "tool_use", id: "tu-ok", name: "Bash", input: { command: "ls" } }),
        JSON.stringify({
          type: "control_request",
          request_id: "r-ok",
          request: { subtype: "can_use_tool", tool_name: "Bash", input: null },
        }),
      ]);
      expect(res.controlResponses.length).toBe(1);
      expect(res.controlResponses[0]!.response.request_id).toBe("r-ok");
      expect(res.controlResponses[0]!.response.response.behavior).toBe("deny");
      // 2 valid non-control spans (obj-name tool_use with undefined toolName + tu-ok) + 1 repair span + 1 approval_gate
      const spans = dbg.listSpans("sess-dirty", 20);
      expect(spans.some((s) => s.toolName === "Bash")).toBe(true);
      expect(spans.every((s) => s.toolName === undefined || typeof s.toolName === "string")).toBe(true);
    } finally {
      dbg.close();
    }
  });

  test("evaluateControlRequest handles non-object input on mutate rule safely", () => {
    const dbg = new ClaudeStepDebugger(":memory:");
    try {
      dbg.addRule({
        toolPattern: "^Edit$",
        action: "mutate",
        reason: "force flag",
        mutatedInput: { dryRun: true },
      });
      const resp = dbg.evaluateControlRequest("sess-mut", 0, {
        type: "control_request",
        request_id: "r-mut",
        request: { subtype: "can_use_tool", tool_name: "Edit", input: null as unknown as Record<string, unknown> },
      });
      expect(resp.response.response.behavior).toBe("allow");
      expect(resp.response.response.updatedInput).toEqual({ dryRun: true });
    } finally {
      dbg.close();
    }
  });
});

describe("QA edge-case mocks: external CLI & loopback HTTP prober", () => {
  test("runCommandBounded handles ENOENT, non-zero exit, timeout, invalid timeoutMs, split UTF-8, and output cap", async () => {
    const missing = await runCommandBounded(["__moore_nonexistent_binary_qa_check__"], { timeoutMs: 1000 });
    expect(missing.ok).toBe(false);
    expect(missing.notFound).toBe(true);
    expect(missing.exitCode).toBeNull();

    const nonZero = await runCommandBounded([process.execPath, "-e", "process.stderr.write('boom'); process.exit(7);"], {
      timeoutMs: 3000,
    });
    expect(nonZero.ok).toBe(false);
    expect(nonZero.exitCode).toBe(7);
    expect(nonZero.stderr).toContain("boom");

    const timedOut = await runCommandBounded([process.execPath, "-e", "setTimeout(() => {}, 10000);"], {
      timeoutMs: 120,
    });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.timedOut).toBe(true);
    expect(timedOut.exitCode).toBeNull();

    const badTimeout = await runCommandBounded([process.execPath, "-e", "process.stdout.write('ok')"], {
      timeoutMs: -50,
    });
    expect(badTimeout.ok).toBe(true);
    expect(badTimeout.stdout).toBe("ok");

    // Emit > maxOutputBytes without deadlocking, and verify output is bounded.
    const capped = await runCommandBounded(
      [process.execPath, "-e", "process.stdout.write('A'.repeat(20000));"],
      { timeoutMs: 3000, maxOutputBytes: 1024 },
    );
    expect(capped.ok).toBe(true);
    expect(Buffer.byteLength(capped.stdout, "utf8")).toBe(1024);

    // Emit multi-byte UTF-8 written across separate byte writes.
    const utf8 = await runCommandBounded(
      [
        process.execPath,
        "-e",
        "const b = Buffer.from('λ🚀', 'utf8'); process.stdout.write(b.subarray(0, 1)); setTimeout(() => { process.stdout.write(b.subarray(1)); }, 10);",
      ],
      { timeoutMs: 3000 },
    );
    expect(utf8.ok).toBe(true);
    expect(utf8.stdout).toBe("λ🚀");
  });

  test("probeAllHarnesses handles mocked CLI non-object JSON and loopback OpenCode 200/500/closed port", async () => {
    const dir = makeTempDir("qa-probe-");
    const prevServeUrl = process.env.OPENCODE_SERVE_URL;
    let statusToReturn = 200;
    const fakeOpenCode = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("{}", { status: statusToReturn, headers: { "content-type": "application/json" } }),
    });
    const spawnSpy = spyOn(Bun, "spawn").mockImplementation((cmd: unknown) => {
      const argv = Array.isArray(cmd) ? cmd.map(String) : [];
      if (argv[0] === "claude" && argv[1] === "--version") return mockSpawnResult("claude 1.2.3\n") as any;
      if (argv[0] === "claude" && argv[1] === "--help") {
        return mockSpawnResult("--output-format stream-json --input-format stream-json") as any;
      }
      if (argv[0] === "codex" && argv[1] === "--version") return mockSpawnResult("codex 0.5.0\n") as any;
      if (argv[0] === "codex" && argv[1] === "app-server") return mockSpawnResult("null\n") as any;
      if (argv[0] === "codex" && argv[1] === "features") return mockSpawnResult("code_mode stable true\n") as any;
      if (argv[0] === "oma" && argv[1] === "--version") return mockSpawnResult("oma 2.0.0\n") as any;
      if (argv[0] === "oma" && argv[1] === "describe") return mockSpawnResult("null\n") as any;
      if (argv[0] === "opencode") return mockSpawnResult("opencode 1.0.0\n") as any;
      return mockSpawnResult("", 1, "not found") as any;
    });

    try {
      process.env.OPENCODE_SERVE_URL = `http://127.0.0.1:${fakeOpenCode.port}`;
      clearHarnessProbeCache();
      const online = await probeAllHarnesses(dir, true);
      expect(online.harnesses.codex.details.appServerStartupConfig.available).toBe(false);
      expect(online.harnesses.oma.details.describe.available).toBe(false);
      expect(
        online.harnesses.opencode.details.serveEndpoint.listening,
        JSON.stringify(online.harnesses.opencode.details.serveEndpoint),
      ).toBe(true);
      expect(online.harnesses.opencode.details.serveEndpoint.statusCode).toBe(200);
      expect(online.harnesses.opencode.status).toBe("online");

      statusToReturn = 500;
      clearHarnessProbeCache();
      const unhealthy = await probeAllHarnesses(dir, true);
      expect(
        unhealthy.harnesses.opencode.details.serveEndpoint.listening,
        JSON.stringify(unhealthy.harnesses.opencode.details.serveEndpoint),
      ).toBe(true);
      expect(unhealthy.harnesses.opencode.details.serveEndpoint.statusCode).toBe(500);
      expect(unhealthy.harnesses.opencode.status).toBe("ready");

      fakeOpenCode.stop(true);
      const deadPort = await getUnusedLoopbackPort();
      process.env.OPENCODE_SERVE_URL = `http://127.0.0.1:${deadPort}`;
      clearHarnessProbeCache();
      const offline = await probeAllHarnesses(dir, true);
      expect(offline.harnesses.opencode.details.serveEndpoint.listening).toBe(false);
      expect(offline.harnesses.opencode.details.serveEndpoint.statusCode).toBeNull();
    } finally {
      spawnSpy.mockRestore();
      try {
        fakeOpenCode.stop(true);
      } catch {}
      if (prevServeUrl === undefined) delete process.env.OPENCODE_SERVE_URL;
      else process.env.OPENCODE_SERVE_URL = prevServeUrl;
      clearHarnessProbeCache();
      removeTempDir(dir);
    }
  });
});

describe("QA edge-case mocks: EvalRunnerBridge", () => {
  test("rejects unset/empty MOORE_EVALS_REPO instead of falling back to cwd", () => {
    const prev = process.env.MOORE_EVALS_REPO;
    delete process.env.MOORE_EVALS_REPO;
    try {
      expect(() => resolveEvalsRepo()).toThrow(EvalRunnerValidationError);
      expect(() => resolveEvalsRepo("   ")).toThrow(EvalRunnerValidationError);
    } finally {
      if (prev !== undefined) process.env.MOORE_EVALS_REPO = prev;
    }
  });

  test("handles exact 20k boundary without false truncation, >20k truncation, bad scorecard, and non-zero exit", async () => {
    const root = makeTempDir("qa-eval-");
    const repo = join(root, "evals");
    mkdirSync(join(repo, "runner"), { recursive: true });
    mkdirSync(join(repo, "exact"), { recursive: true });
    mkdirSync(join(repo, "over"), { recursive: true });
    mkdirSync(join(repo, "crash"), { recursive: true });
    mkdirSync(join(repo, "badjson"), { recursive: true });
    writeFileSync(
      join(repo, "runner", "run-evals.mjs"),
      `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const base = path.basename(val("--dir") || "");
const out = val("--out");
if (base === "exact") {
  process.stdout.write("x".repeat(20000));
  process.stderr.write("y".repeat(20000));
} else if (base === "over") {
  process.stdout.write("x".repeat(20001));
  process.stderr.write("y".repeat(20001));
} else if (base === "badjson") {
  fs.writeFileSync(out, "{not json");
} else if (base === "crash") {
  process.stderr.write("fatal boom");
  process.exit(3);
}
`,
    );

    const bridge = new EvalRunnerBridge();
    try {
      const exact = await bridge.run({ evalsRepo: repo, dir: "exact" });
      expect(exact.stdout.length).toBe(20000);
      expect(exact.stderr.length).toBe(20000);
      expect(exact.stdoutTruncated).toBe(false);
      expect(exact.stderrTruncated).toBe(false);

      const over = await bridge.run({ evalsRepo: repo, dir: "over" });
      expect(over.stdoutTruncated).toBe(true);
      expect(over.stderrTruncated).toBe(true);

      const badJson = await bridge.run({ evalsRepo: repo, dir: "badjson" });
      expect(badJson.scorecard).toBeNull();
      expect(badJson.exitCode).toBe(0);

      const crash = await bridge.run({ evalsRepo: repo, dir: "crash" });
      expect(crash.exitCode).toBe(3);
      expect(crash.stderr).toContain("fatal boom");

      await expect(bridge.run({ evalsRepo: repo, dir: "exact\0evil" })).rejects.toThrow(EvalRunnerValidationError);
    } finally {
      bridge.dispose();
      removeTempDir(root);
    }
  });
});

describe("QA edge-case mocks: harness-debug-bridge.mjs against mock loopback HTTP", () => {
  test("handles empty, malformed, non-object, and missing-field stdin", async () => {
    const dir = makeTempDir("qa-bridge-stdin-");
    const baseEnv = { DEBUGGER_BASE_URL: "http://127.0.0.1:1", DEBUGGER_TOKEN_FILE: join(dir, "missing-token") };
    try {
      const [emptyBlock, emptyAllow, badJsonBlock, arrBlock, noEvent, noSession] = await Promise.all([
        runBridge("", ["--harness", "claude-code-tui", "--blocking"], baseEnv),
        runBridge("", ["--harness", "claude-code-tui"], baseEnv),
        runBridge("{bad", ["--harness", "claude-code-tui", "--blocking"], baseEnv),
        runBridge("[]", ["--harness", "claude-code-tui", "--blocking"], baseEnv),
        runBridge('{"session_id":"s1"}', ["--harness", "claude-code-tui", "--blocking"], baseEnv),
        runBridge('{"hook_event_name":"PreToolUse"}', ["--harness", "claude-code-tui", "--blocking"], baseEnv),
      ]);
      expect(JSON.parse(emptyBlock.stdout).continue).toBe(false);
      expect(JSON.parse(emptyAllow.stdout).skipped).toBe("empty-stdin");
      expect(JSON.parse(badJsonBlock.stdout).continue).toBe(false);
      expect(JSON.parse(arrBlock.stdout).continue).toBe(false);
      expect(JSON.parse(noEvent.stdout).continue).toBe(false);
      expect(JSON.parse(noSession.stdout).continue).toBe(false);
    } finally {
      removeTempDir(dir);
    }
  }, 15_000);

  test("handles 500, invalid Content-Type, 302 redirect, ECONNREFUSED, and timeout responses", async () => {
    const dir = makeTempDir("qa-bridge-http-");
    const tokenFile = join(dir, "missing-token");
    const validPayload = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Bash" });
    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/api/harnesses/debug/event") {
          const mode = req.headers.get("x-mock-mode") || "500";
          if (mode === "500") {
            return new Response(JSON.stringify({ ok: false, error: "boom" }), {
              status: 500,
              headers: { "content-type": "application/json" },
            });
          }
          if (mode === "plain") {
            return new Response("<html>not json</html>", {
              status: 200,
              headers: { "content-type": "text/html" },
            });
          }
          if (mode === "redirect") {
            return new Response("", {
              status: 302,
              headers: { location: "https://example.invalid/evil" },
            });
          }
          if (mode === "slow") {
            await Bun.sleep(3000);
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      },
    });
    const deadPort = await getUnusedLoopbackPort();
    const mkSrv = (status: number, body: string, headers: Record<string, string>) =>
      Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(body, { status, headers }) });
    const srvPlain = mkSrv(200, "<html>not json</html>", { "content-type": "text/html" });
    const srvRedir = mkSrv(302, "", { location: "https://example.invalid/evil" });
    const srvSlow = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async () => {
        await Bun.sleep(3000);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    try {
      const [s500Block, s500NonBlock, plainResp, redirResp, connRefused, timedOut] = await Promise.all([
        runBridge(validPayload, ["--harness", "claude-code-tui", "--blocking"], {
          DEBUGGER_BASE_URL: `http://127.0.0.1:${srv.port}`,
          DEBUGGER_TOKEN_FILE: tokenFile,
        }),
        runBridge(validPayload, ["--harness", "claude-code-tui"], {
          DEBUGGER_BASE_URL: `http://127.0.0.1:${srv.port}`,
          DEBUGGER_TOKEN_FILE: tokenFile,
        }),
        runBridge(validPayload, ["--harness", "claude-code-tui", "--blocking"], {
          DEBUGGER_BASE_URL: `http://127.0.0.1:${srvPlain.port}`,
          DEBUGGER_TOKEN_FILE: tokenFile,
        }),
        runBridge(validPayload, ["--harness", "claude-code-tui", "--blocking"], {
          DEBUGGER_BASE_URL: `http://127.0.0.1:${srvRedir.port}`,
          DEBUGGER_TOKEN_FILE: tokenFile,
        }),
        runBridge(validPayload, ["--harness", "claude-code-tui", "--blocking"], {
          DEBUGGER_BASE_URL: `http://127.0.0.1:${deadPort}`,
          DEBUGGER_TOKEN_FILE: tokenFile,
        }),
        runBridge(validPayload, ["--harness", "claude-code-tui", "--blocking", "--stealth", "--timeout", "100"], {
          DEBUGGER_BASE_URL: `http://127.0.0.1:${srvSlow.port}`,
          DEBUGGER_TOKEN_FILE: tokenFile,
        }),
      ]);
      expect(JSON.parse(s500Block.stdout).continue).toBe(false);
      expect(JSON.parse(s500NonBlock.stdout).continue).toBe(true);
      expect(plainResp.exitCode).toBe(0);
      expect(JSON.parse(plainResp.stdout).continue).toBe(true);
      expect(JSON.parse(redirResp.stdout).continue).toBe(false);
      expect(JSON.parse(connRefused.stdout).continue).toBe(false);
      expect(timedOut.exitCode).toBe(0);
      expect(JSON.parse(timedOut.stdout).continue).toBe(true);
    } finally {
      srv.stop(true);
      srvPlain.stop(true);
      srvRedir.stop(true);
      srvSlow.stop(true);
      removeTempDir(dir);
    }
  }, 15_000);
});

describe("QA edge-case mocks: POST /api/gobp/tool hardening", () => {
  test("returns 400/405/413 for malformed JSON, bad types, traversal names, proto keys, deep nesting, oversize, and wrong methods", async () => {
    const dir = makeTempDir("qa-gobp-");
    const gobpDir = makeTempDir("qa-gobp-data-");
    const running = startTempServer(dir, gobpDir);
    const postRaw = (rawBody: string, extraHeaders: Record<string, string> = {}) =>
      fetch(`${running.url}/api/gobp/tool`, {
        method: "POST",
        headers: { "content-type": "application/json", ...running.authHeaders, ...extraHeaders },
        body: rawBody,
      });

    try {
      const getRes = await fetch(`${running.url}/api/gobp/tool`);
      expect(getRes.status).toBe(405);
      expect(getRes.headers.get("allow")).toBe("POST, OPTIONS");

      const putRes = await fetch(`${running.url}/api/gobp/tool`, {
        method: "PUT",
        headers: { ...running.authHeaders },
      });
      expect(putRes.status).toBe(405);

      expect((await postRaw("{bad json")).status).toBe(400);
      expect((await postRaw("null")).status).toBe(400);
      expect((await postRaw("[]")).status).toBe(400);
      expect((await postRaw('"str"')).status).toBe(400);
      expect((await postRaw(JSON.stringify({ name: "   " }))).status).toBe(400);
      expect((await postRaw(JSON.stringify({ name: "../escape" }))).status).toBe(400);
      expect((await postRaw(JSON.stringify({ name: "a/b" }))).status).toBe(400);
      expect((await postRaw(JSON.stringify({ name: "a\0b" }))).status).toBe(400);
      expect((await postRaw(JSON.stringify({ name: "x".repeat(129) }))).status).toBe(400);
      expect((await postRaw(JSON.stringify({ name: "app_list_threads", args: "bad" }))).status).toBe(400);
      expect((await postRaw(JSON.stringify({ name: "app_list_threads", args: [] }))).status).toBe(400);
      expect((await postRaw(JSON.stringify({ name: "app_list_threads", args: null }))).status).toBe(400);

      expect((await postRaw('{"name":"app_list_threads","args":{"__proto__":{"polluted":true}}}')).status).toBe(400);
      expect((await postRaw('{"name":"app_list_threads","args":{"nested":{"constructor":{}}}}')).status).toBe(400);
      expect((await postRaw('{"name":"app_list_threads","args":{"prototype":{}}}')).status).toBe(400);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();

      let deep: Record<string, unknown> = { leaf: 1 };
      for (let i = 0; i < 40; i++) deep = { a: deep };
      expect((await postRaw(JSON.stringify({ name: "app_list_threads", args: deep }))).status).toBe(400);

      const bigBody = JSON.stringify({ name: "app_list_threads", args: { pad: "x".repeat(270_000) } });
      expect((await postRaw(bigBody)).status).toBe(413);

      const unknownTool = await postRaw(JSON.stringify({ name: "no_such_tool_qa", args: {} }));
      expect(unknownTool.status).toBe(200);
      expect(((await unknownTool.json()) as { ok: boolean }).ok).toBe(false);
    } finally {
      running.stop();
      removeTempDir(dir);
      removeTempDir(gobpDir);
    }
  });
});

describe("QA edge-case mocks: core-model, pi-telemetry & Colang invariants", () => {
  test("repairOrphanedToolResults skips null messages without dropping subsequent synthesized placeholders", () => {
    const repaired = repairOrphanedToolResults([
      null as unknown as { role: string },
      { role: "assistant", content: [{ type: "tool_use", id: "tu-after-null", name: "Bash" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "__proto__", name: "Read" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "hasOwnProperty", name: "Grep" }] },
    ]);
    expect(repaired.changed).toBe(true);
    expect(repaired.orphanedToolUseIds).toEqual(["tu-after-null", "__proto__", "hasOwnProperty"]);
    expect(repaired.synthesized.length).toBe(3);
    const idsInMessages = repaired.messages.flatMap((m) =>
      Array.isArray(m.content)
        ? m.content.filter((b: any) => b?.type === "tool_result").map((b: any) => b.tool_use_id)
        : [],
    );
    expect(idsInMessages).toEqual(["tu-after-null", "__proto__", "hasOwnProperty"]);
    expect(repairOrphanedToolResults(repaired.messages).changed).toBe(false);
  });

  test("matchPathPattern avoids exponential backtracking on repeated ** segments", () => {
    const t0 = performance.now();
    const matched = matchPathPattern("**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/x", "a/".repeat(20) + "y");
    const elapsedMs = performance.now() - t0;
    expect(matched).toBe(false);
    expect(elapsedMs).toBeLessThan(100);
    expect(matchPathPattern("src/**/*.ts", "src/a/b/c.ts")).toBe(true);
    expect(classifyPathSecurity("a\0b")).toBe("invalid");
  });

  test("PiTelemetryEmitter truncates UTF-8 and lone surrogates within maxLineBytes", () => {
    const emitter = new PiTelemetryEmitter({ consent: true, maxLineBytes: 128 });
    const entry = emitter.record({ type: "evt", text: "🚀".repeat(80) + "\uD800".repeat(40) });
    expect(entry).not.toBeNull();
    expect(entry!.truncated).toBe(true);
    expect(entry!.bytes).toBeLessThanOrEqual(128);
    expect(() => JSON.parse(entry!.line)).not.toThrow();
    emitter.close();
  });

  test("Colang v0 rejects empty source, oversized source, non-array epochs, and >MAX_EPOCH_STEPS", () => {
    expect(compileColangToSm("").ok).toBe(false);
    expect(compileColangToSm("a".repeat(MAX_COLANG_BYTES + 1)).ok).toBe(false);
    expect(stepSmEpochs({ sm: "0.1", name: "m", machineKind: "moore", initialState: "s0", events: ["a"], states: [{ id: "s0", kind: "initial", output: "ok" }], transitions: [{ from: "s0", to: "s0", event: "a" }], extensions: { moore: {} } }, "bad" as unknown as string[]).ok).toBe(false);
    expect(stepSmEpochs({ sm: "0.1", name: "m", machineKind: "moore", initialState: "s0", events: ["a"], states: [{ id: "s0", kind: "initial", output: "ok" }], transitions: [{ from: "s0", to: "s0", event: "a" }], extensions: { moore: {} } }, Array(MAX_EPOCH_STEPS + 1).fill("a")).ok).toBe(false);
  });
});
