// windows-hide-guard: exempt-test-fixture
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assertLoopbackBindHost, startDebuggerServer, type RunningDebuggerServer } from "../server.ts";
import { AutomatonDebuggerStore } from "../src/nl-automaton-compiler.ts";
import { AutomatonTimeMachine } from "../src/automaton-time-machine.ts";
import { InteractiveStepQueue } from "../src/step-queue.ts";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import { UiLivestreamHub, renderLivestreamHtml } from "../src/livestream-hub.ts";
import { attachHarness, clearDiscoveryCache, discoverHarnesses, HARNESS_CATALOG } from "../src/harness-discovery.ts";
import { runCommandBounded } from "../src/harness-prober.ts";
import { sessionAutomatonName } from "../src/harness-debug-adapters.ts";
import { dispatchSymmetricCommand } from "../src/reverse-driver.ts";
import { assertAllowedHookCommand, HookCommandPolicyError } from "../src/hook-breakpoint-bridge.ts";
import { cdpInspectUrl } from "../../plugins/omc-cdp-visual-debugger/src/cdp-xray-engine.ts";

const WORKSPACE_ROOT = resolve(import.meta.dir, "../..");

describe("Wave 1 Security, Perf, Breakpoint & Time-Machine Hardening (#19)", () => {
  let running: RunningDebuggerServer;
  let tempDir: string;
  let publicDir: string;
  let dbPath: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "wave1-hardening-"));
    publicDir = join(tempDir, "public");
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(join(publicDir, "index.html"), "<!doctype html><html><body>OK</body></html>");
    writeFileSync(join(publicDir, "app.js"), "console.log('ok');");
    // Sibling directory sharing prefix with publicDir (public-secret)
    const siblingDir = join(tempDir, "public-secret");
    mkdirSync(siblingDir, { recursive: true });
    writeFileSync(join(siblingDir, "secret.txt"), "TOP-SECRET");

    dbPath = join(tempDir, "debugger.sqlite");
    running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: WORKSPACE_ROOT,
      publicDir,
      dbPath,
    });
  });

  afterAll(() => {
    running.stop();
    rmSync(tempDir, { recursive: true, force: true });
  });

  test("rejects cross-origin OPTIONS & POST with 403 on /api/hooks/dry-run and echoes canonical loopback Origin", async () => {
    const evilOptions = await fetch(`${running.url}/api/hooks/dry-run`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(evilOptions.status).toBe(403);
    expect(evilOptions.headers.get("access-control-allow-origin")).toBeNull();
    expect(evilOptions.headers.get("vary") ?? "").toContain("Origin");

    const evilPost = await fetch(`${running.url}/api/hooks/dry-run`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ command: "echo nope" }),
    });
    expect(evilPost.status).toBe(403);
    expect(evilPost.headers.get("access-control-allow-origin")).toBeNull();

    const loopbackOrigin = "http://localhost:5173";
    const okOptions = await fetch(`${running.url}/api/hooks/dry-run`, {
      method: "OPTIONS",
      headers: { Origin: loopbackOrigin },
    });
    expect(okOptions.status).toBe(204);
    expect(okOptions.headers.get("access-control-allow-origin")).toBe(loopbackOrigin);
    expect(okOptions.headers.get("access-control-allow-origin")).not.toBe("*");
    expect(okOptions.headers.get("vary") ?? "").toContain("Origin");

    const evilBp = await fetch(`${running.url}/api/breakpoints`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://attacker.test" },
      body: JSON.stringify({ toolPattern: "^Bash$", action: "deny" }),
    });
    expect(evilBp.status).toBe(403);

    const evilSse = await fetch(`${running.url}/api/ui/watch`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(evilSse.status).toBe(403);
  });

  test("GET /assets/ returns 404 (never 500 EISDIR) and blocks sibling-prefix traversal", async () => {
    const dirRes = await fetch(`${running.url}/assets/`);
    expect(dirRes.status).toBe(404);

    const travRes = await fetch(`${running.url}/assets/../public-secret/secret.txt`);
    expect(travRes.status).toBe(404);

    const encTravRes = await fetch(`${running.url}/assets/..%2Fpublic-secret%2Fsecret.txt`);
    expect(encTravRes.status).toBe(404);

    const validRes = await fetch(`${running.url}/assets/app.js`);
    expect(validRes.status).toBe(200);
    expect(await validRes.text()).toContain("console.log");
  });

  test("serves CSP on / and /livestream and escapes pushLog XSS without innerHTML", async () => {
    const indexRes = await fetch(`${running.url}/`);
    expect(indexRes.status).toBe(200);
    const indexCsp = indexRes.headers.get("content-security-policy") ?? "";
    expect(indexCsp).toContain("default-src 'self'");
    expect(indexCsp).toContain("object-src 'none'");
    expect(indexCsp).toContain("frame-ancestors 'self'");

    const liveRes = await fetch(`${running.url}/livestream`);
    expect(liveRes.status).toBe(200);
    const liveCsp = liveRes.headers.get("content-security-policy") ?? "";
    expect(liveCsp).toContain("default-src 'self'");
    expect(liveCsp).toContain("object-src 'none'");

    const html = await liveRes.text();
    expect(html).not.toContain("div.innerHTML =");
    expect(html).toContain("textContent");
    expect(html).toContain("film.children.length > 12");
    expect(html).toContain("if (document.hidden) return;");

    const rendered = renderLivestreamHtml("http://127.0.0.1:4129");
    expect(rendered).not.toContain("div.innerHTML");
  });

  test("validateTargetUrl blocks file:, data:, and non-loopback hosts before launching Chrome", async () => {
    await expect(cdpInspectUrl("file:///etc/passwd")).rejects.toThrow(/protocol/i);
    await expect(cdpInspectUrl("data:text/html,<script>alert(1)</script>")).rejects.toThrow(/protocol/i);
    await expect(cdpInspectUrl("http://example.com/")).rejects.toThrow(/loopback/i);
    await expect(cdpInspectUrl("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(/loopback/i);
  });

  test("UiLivestreamHub enforces MAX_CLIENTS=32 and cleans up on AbortSignal", () => {
    const hub = new UiLivestreamHub(publicDir);
    const controllers: AbortController[] = [];
    try {
      for (let i = 0; i < 32; i++) {
        const ac = new AbortController();
        controllers.push(ac);
        const res = hub.createSseResponse({}, ac.signal);
        expect(res.status).toBe(200);
      }
      const overflow = hub.createSseResponse({});
      expect(overflow.status).toBe(503);

      // Aborting one frees a slot immediately
      controllers[0]!.abort();
      const afterAbort = hub.createSseResponse({});
      expect(afterAbort.status).toBe(200);
    } finally {
      for (const ac of controllers) ac.abort();
      hub.close();
    }
  });

  test("attachHarness rejects unsupported harness and HTTP route returns 400/404 accurately", async () => {
    const unsupported = HARNESS_CATALOG.find((h) => !h.supported)!;
    expect(unsupported).toBeTruthy();

    clearDiscoveryCache();
    const res = await fetch(`${running.url}/api/harnesses/attach`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({ harnessId: unsupported.id }),
    });
    // Either 400 (if installed/detected locally and unsupported) or 404 (if not installed locally)
    expect([400, 404]).toContain(res.status);
    const body = (await res.json()) as { ok: boolean; reason?: string };
    expect(body.ok).toBe(false);
    if (res.status === 400) expect(body.reason).toBe("unsupported");

    const directRes = await attachHarness(tempDir, { harnessId: "nonexistent-harness-xyz" });
    expect(directRes.ok).toBe(false);
    expect(directRes.reason).toBe("not_found");
  }, 25_000);

  test("step() prioritizes (event && targetState) -> event -> targetState and rejects unmatched explicit args", () => {
    const store = new AutomatonDebuggerStore(":memory:");
    try {
      const aut = store.compileStructuredAndSave({
        name: "Multi-Edge Machine",
        machineKind: "moore",
        initialState: "S0",
        states: [
          { id: "S0", label: "S0", kind: "initial", output: "zero", description: "", breakpointTools: [] },
          { id: "S1", label: "S1", kind: "normal", output: "one", description: "", breakpointTools: [] },
          { id: "S2", label: "S2", kind: "accept", output: "two", description: "", breakpointTools: [] },
        ],
        transitions: [
          { from: "S0", to: "S1", event: "go", breakpoint: false },
          { from: "S0", to: "S2", event: "go", breakpoint: true },
          { from: "S0", to: "S1", event: "alt", breakpoint: false },
        ],
      });

      // Exact (event && targetState) wins over first matching event
      const r1 = store.step(aut.automatonId, { event: "go", targetState: "S2" });
      expect(r1.frame.toState).toBe("S2");
      expect(r1.frame.event).toBe("go");
      expect(r1.frame.breakpointHit).toBe(true);

      // Rewind to S0 and verify unmatched explicit event throws
      store.timeTravel(aut.automatonId, 0);
      expect(() => store.step(aut.automatonId, { event: "no_such_event" })).toThrow(/No matching outgoing transition/);

      // Indexed lookup by name
      expect(store.getAutomatonByName("Multi-Edge Machine")?.automatonId).toBe(aut.automatonId);
      expect(store.getAutomatonByName("Does Not Exist")).toBeNull();
    } finally {
      store.close();
    }
  });

  test("Time-Machine forkFromSnapshot and replayVerify preserve structure and >200 frames without truncation", () => {
    const tmDir = mkdtempSync(join(tmpdir(), "wave1-tm-"));
    const tmDb = join(tmDir, "tm.sqlite");
    const store = new AutomatonDebuggerStore(tmDb);
    const tm = new AutomatonTimeMachine(tmDb);
    try {
      const aut = store.compileStructuredAndSave({
        name: "Structured Loop 205",
        machineKind: "moore",
        initialState: "A",
        states: [
          { id: "A", label: "A", kind: "initial", output: "out_a_custom", description: "", breakpointTools: ["Bash"] },
          { id: "B", label: "B", kind: "accept", output: "out_b_custom", description: "", breakpointTools: [] },
        ],
        transitions: [
          { from: "A", to: "B", event: "tick", breakpoint: true },
          { from: "B", to: "A", event: "tock", breakpoint: false },
        ],
      });

      // Step 205 times (> old 200-frame cap)
      for (let i = 0; i < 205; i++) {
        store.step(aut.automatonId, { event: i % 2 === 0 ? "tick" : "tock" });
      }
      const snap = tm.freezeSnapshot(store, aut.automatonId, { branchName: "long-main" });
      expect(snap.stepIndexAtFreeze).toBe(205);
      expect(snap.framesJson.length).toBe(205);

      const replay = tm.replayVerify(store, snap.snapshotId);
      expect(replay.ok).toBe(true);
      expect(replay.stateHashMatch).toBe(true);
      expect(replay.replayedSteps).toBe(205);
      expect(replay.finalState).toBe("B");

      const { forkedAutomaton } = tm.forkFromSnapshot(store, snap.snapshotId, "exp-branch");
      expect(forkedAutomaton.stepCount).toBe(205);
      expect(forkedAutomaton.currentState).toBe("B");
      // Verify structural outputs & breakpoints preserved (not lossy NL recompile)
      expect(forkedAutomaton.states.find((s) => s.id === "A")?.output).toBe("out_a_custom");
      expect(forkedAutomaton.states.find((s) => s.id === "A")?.breakpointTools).toContain("Bash");
      expect(forkedAutomaton.transitions.find((t) => t.event === "tick")?.breakpoint).toBe(true);
    } finally {
      tm.close();
      store.close();
      rmSync(tmDir, { recursive: true, force: true });
    }
  });

  test("resolveBreak enforces immutability and plain-object mutatedInput; addRule validates action", () => {
    const sq = new InteractiveStepQueue(":memory:");
    const dbg = new ClaudeStepDebugger(":memory:");
    try {
      const brk = sq.enqueuePause({
        sessionId: "s-imm",
        toolName: "Bash",
        stateId: "ACTIVE",
        reason: "test",
        toolInput: { cmd: "ls" },
      });

      expect(() =>
        sq.resolveBreak(brk.breakId, "mutate", { mutatedInput: ["bad"] as any }),
      ).toThrow(/plain object/i);
      expect(() =>
        sq.resolveBreak(brk.breakId, "mutate", { mutatedInput: null as any }),
      ).toThrow(/plain object/i);

      const resolved = sq.resolveBreak(brk.breakId, "approve");
      expect(resolved.status).toBe("approved");
      expect(() => sq.resolveBreak(brk.breakId, "deny")).toThrow(/already resolved/i);

      expect(() =>
        dbg.addRule({ toolPattern: "^Bash$", action: "bogus" as any, reason: "invalid" }),
      ).toThrow(/Invalid breakpoint action/i);
    } finally {
      sq.close();
      dbg.close();
    }
  });

  test("compile-definition and compile-scxml emit causalCutSeq, deduplicate mirrored breakpoints, and validate name", async () => {
    const defRes = await fetch(`${running.url}/api/automaton/compile-definition`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({
        name: "Structured Moore Machine",
        machineKind: "moore",
        states: [
          { id: "Q1", kind: "initial", output: "0" },
          { id: "Q2", kind: "accept", output: "1" },
        ],
        transitions: [{ from: "Q1", to: "Q2", event: "0" }],
      }),
    });
    expect(defRes.status).toBe(201);
    const seq1 = Number(defRes.headers.get("x-causal-cut-seq"));
    expect(seq1).toBeGreaterThan(0);
    const defBody = (await defRes.json()) as { ok: boolean; automaton: { automatonId: string }; causalCutSeq: number };
    expect(defBody.causalCutSeq).toBe(seq1);

    const scxmlXml = `<scxml xmlns="http://www.w3.org/2005/07/scxml" xmlns:moore="https://agentic-resources.dev/ns/moore" version="1.0" initial="IDLE"><state id="IDLE" moore:breakpointTools="Bash"><transition event="go" target="DONE"/></state><final id="DONE"/></scxml>`;
    const badName = await fetch(`${running.url}/api/automaton/compile-scxml`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({ scxml: scxmlXml, name: "   " }),
    });
    expect(badName.status).toBe(400);

    const scxmlRes = await fetch(`${running.url}/api/automaton/compile-scxml`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({ scxml: scxmlXml, name: "SCXML Symmetric" }),
    });
    expect(scxmlRes.status).toBe(201);
    const seq2 = Number(scxmlRes.headers.get("x-causal-cut-seq"));
    expect(seq2).toBeGreaterThan(seq1);

    // Second identical compile should NOT duplicate the mirrored breakpoint rule
    const scxmlRes2 = await fetch(`${running.url}/api/automaton/compile-scxml`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({ scxml: scxmlXml, name: "SCXML Symmetric" }),
    });
    expect(scxmlRes2.status).toBe(201);
    const bpBody = (await (await fetch(`${running.url}/api/breakpoints`)).json()) as {
      rules: Array<{ toolPattern: string; reason: string }>;
    };
    const matching = bpBody.rules.filter(
      (r) => r.toolPattern === "^Bash$" && r.reason === "Automaton SCXML Symmetric @ state IDLE",
    );
    expect(matching.length).toBe(1);

    const exportRes = await fetch(`${running.url}/api/automaton/${defBody.automaton.automatonId}/export.scxml?raw=1`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("content-disposition")).toMatch(/^attachment; filename="[A-Za-z0-9._-]+\.scxml"$/);
  });

  test("frozen session automaton skips step but still evaluates blocking gate and reports clamped timeoutMs", async () => {
    const attach = await fetch(`${running.url}/api/harnesses/debug/attach`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({ harnessId: "claude-code-tui", sessionId: "frozen-ses" }),
    });
    const attached = (await attach.json()) as { automatonId: string };

    // Freeze the session automaton
    const freezeRes = await fetch(`${running.url}/api/automaton/freeze`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({ automatonId: attached.automatonId, frozen: true }),
    });
    expect(freezeRes.status).toBe(200);

    // Non-gate event should NOT step when frozen
    const stepEvent = await fetch(`${running.url}/api/harnesses/debug/event`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({ harnessId: "claude-code-tui", sessionId: "frozen-ses", event: "SessionStart" }),
    });
    const stepBody = (await stepEvent.json()) as any;
    expect(stepBody.ok).toBe(true);
    expect(stepBody.frozen).toBe(true);
    expect(stepBody.stepped).toBe(false);
    expect(stepBody.automaton.currentState).toBe("IDLE");

    // Blocking gate should STILL evaluate and report clamped timeoutMs
    const gateRes = await fetch(`${running.url}/api/harnesses/debug/event`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({
        harnessId: "claude-code-tui",
        sessionId: "frozen-ses",
        event: "PreToolUse",
        toolName: "Bash",
        blocking: true,
        timeoutMs: 10, // clamped up to 50ms
      }),
    });
    const gateBody = (await gateRes.json()) as any;
    expect(gateBody.gate).toBe(true);
    expect(gateBody.timeoutMs).toBe(50);
    expect(gateBody.decision.continue).toBe(false);
  });

  test("pauseAutomaton does not fall back to default automaton when explicit automatonId is missing", async () => {
    const store = new AutomatonDebuggerStore(":memory:");
    const tm = new AutomatonTimeMachine(":memory:");
    const sq = new InteractiveStepQueue(":memory:");
    const dbg = new ClaudeStepDebugger(":memory:");
    try {
      const out = await dispatchSymmetricCommand(
        { store, timeMachine: tm, stepQueue: sq, stepDebugger: dbg, workspaceRoot: WORKSPACE_ROOT },
        { verb: "step.pause", origin: "hook", args: { automatonId: "aut-does-not-exist", stateId: "FALLBACK_STATE" } },
      );
      expect((out.break as any).stateId).toBe("FALLBACK_STATE");
    } finally {
      dbg.close();
      sq.close();
      tm.close();
      store.close();
    }
  });

  test("sessionAutomatonName avoids collisions for sanitized or >64-char session IDs", () => {
    expect(sessionAutomatonName("claude-code-tui", "simple_id-1")).toBe("harness-session:claude-code-tui:simple_id-1");
    const a = sessionAutomatonName("claude-code-tui", "foo:bar");
    const b = sessionAutomatonName("claude-code-tui", "foo/bar");
    expect(a).not.toBe(b);
    expect(a).toMatch(/-[0-9a-f]{8}$/);
    expect(b).toMatch(/-[0-9a-f]{8}$/);

    const long1 = sessionAutomatonName("claude-code-tui", "a".repeat(80) + "1");
    const long2 = sessionAutomatonName("claude-code-tui", "a".repeat(80) + "2");
    expect(long1).not.toBe(long2);
  });

  test("harness-debug-bridge.mjs fails closed on malformed JSON and missing event/session in --blocking mode", async () => {
    const bridgePath = join(import.meta.dir, "..", "hooks", "harness-debug-bridge.mjs");
    for (const input of ["{not-json", JSON.stringify({ session_id: "s1" }), JSON.stringify({ hook_event_name: "PreToolUse" })]) {
      const proc = Bun.spawn([process.execPath, bridgePath, "--harness", "claude-code-tui", "--blocking", "--timeout", "1000"], {
        env: { ...process.env, DEBUGGER_BASE_URL: running.url, DEBUGGER_TOKEN_FILE: running.tokenFile },
        stdin: "pipe",
        stdout: "pipe",
      });
      proc.stdin.write(input);
      proc.stdin.end();
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      const decision = JSON.parse(out.trim());
      expect(decision.continue).toBe(false);
    }
  });

  test("rejects evil Host header with 403 and rejects non-loopback bind hosts", async () => {
    const evilHost = await fetch(`${running.url}/api/health`, {
      headers: { Host: "evil.example" },
    });
    expect(evilHost.status).toBe(403);
    expect(evilHost.headers.get("access-control-allow-origin")).toBeNull();

    const wslOnLoopback = await fetch(`${running.url}/api/health`, {
      headers: { Host: "172.24.240.1:4159" },
    });
    expect(wslOnLoopback.status).toBe(403);

    expect(() => assertLoopbackBindHost("0.0.0.0")).toThrow(/Non-loopback bind host/);
    expect(() => assertLoopbackBindHost("::")).toThrow(/Non-loopback bind host/);
    expect(() =>
      startDebuggerServer({
        port: 0,
        hostname: "0.0.0.0",
        workspaceRoot: WORKSPACE_ROOT,
        publicDir,
        dbPath: join(tempDir, "wsl-host.sqlite"),
      }),
    ).toThrow(/Non-loopback bind host/);
  });

  test("assertAllowedHookCommand blocks un-allowlisted shells, outside cwd, and dangerous env overrides", async () => {
    const hookDir = mkdtempSync(join(tmpdir(), "wave1-hook-allow-"));
    const scriptPath = join(hookDir, "safe.mjs");
    writeFileSync(scriptPath, "console.log(JSON.stringify({ continue: true }));\n");
    try {
      // Allowed: script inside workspaceRoot via safe runner
      expect(() => assertAllowedHookCommand(hookDir, `bun "${scriptPath}"`)).not.toThrow();

      // Blocked: arbitrary shell binaries / chained commands / eval flags
      expect(() => assertAllowedHookCommand(hookDir, "cmd /c echo pwn")).toThrow(HookCommandPolicyError);
      expect(() => assertAllowedHookCommand(hookDir, "powershell -c whoami")).toThrow(HookCommandPolicyError);
      expect(() => assertAllowedHookCommand(hookDir, "bash -c id")).toThrow(HookCommandPolicyError);
      expect(() => assertAllowedHookCommand(hookDir, `bun "${scriptPath}" && echo pwn`)).toThrow(HookCommandPolicyError);
      expect(() => assertAllowedHookCommand(hookDir, `bun -e "process.exit(0)"`)).toThrow(HookCommandPolicyError);

      // Blocked: dangerous env overrides
      expect(() =>
        assertAllowedHookCommand(hookDir, `bun "${scriptPath}"`, undefined, { NODE_OPTIONS: "--require evil.js" }),
      ).toThrow(/Forbidden hook env override/i);
      expect(() =>
        assertAllowedHookCommand(hookDir, `bun "${scriptPath}"`, undefined, { PATH: "/tmp/evil" }),
      ).toThrow(/Forbidden hook env override/i);

      // Blocked: cwd outside workspaceRoot
      expect(() => assertAllowedHookCommand(hookDir, `bun "${scriptPath}"`, "..")).toThrow(/outside workspaceRoot/i);

      // HTTP /api/hooks/dry-run returns 403 on blocked command
      const httpRes = await fetch(`${running.url}/api/hooks/dry-run`, {
        method: "POST",
        headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
        body: JSON.stringify({ command: "cmd /c echo pwn" }),
      });
      expect(httpRes.status).toBe(403);
    } finally {
      rmSync(hookDir, { recursive: true, force: true });
    }
  });

  test("sensitive GET routes and 404 fallback reject evil Origin with 403 and emit no ACAO wildcard", async () => {
    const routes = [
      "/api/harnesses/discover",
      "/api/harnesses/probe",
      "/api/hooks/audit",
      "/api/handoffs",
      "/api/harnesses/attach",
      "/api/federation/manifest",
      "/api/breakpoints",
      "/api/step/spans",
      "/api/claude/sessions",
      "/api/does-not-exist",
    ];
    for (const route of routes) {
      const evil = await fetch(`${running.url}${route}`, {
        headers: { Origin: "https://evil.example" },
      });
      expect(evil.status).toBe(403);
      expect(evil.headers.get("access-control-allow-origin")).toBeNull();
    }

    // Same-origin / loopback Origin succeeds with echoed canonical origin (not *)
    const okManifest = await fetch(`${running.url}/api/federation/manifest`, {
      headers: { Origin: "http://127.0.0.1:4129" },
    });
    expect(okManifest.status).toBe(200);
    expect(okManifest.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:4129");
    expect(okManifest.headers.get("access-control-allow-origin")).not.toBe("*");

    const health = await fetch(`${running.url}/api/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get("access-control-allow-origin")).toBeNull();
    expect(((await health.json()) as any).sqlitePath).toBeUndefined();
  });

  test("POST /api/reverse/dispatch validates compile.definition and compile.scxml identically to direct routes", async () => {
    const badDef = await fetch(`${running.url}/api/reverse/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({
        verb: "compile.definition",
        origin: "cli",
        args: {
          definition: {
            name: "Structured Moore Machine",
            machineKind: "moore",
            states: [{ id: "FREE_FORM_INVALID", kind: "initial", output: "0" }],
            transitions: [],
          },
        },
      }),
    });
    expect(badDef.status).toBe(400);
    const badDefBody = (await badDef.json()) as { ok: boolean; error: string };
    expect(badDefBody.ok).toBe(false);
    expect(badDefBody.error).toMatch(/enumerated/i);

    const badScxml = await fetch(`${running.url}/api/reverse/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({
        verb: "compile.scxml",
        origin: "cli",
        args: { scxml: "<scxml><state id='A'><transition target='MISSING'/></state></scxml>" },
      }),
    });
    expect(badScxml.status).toBe(400);
  });

  test("malformed percent-encoding returns HTTP 400 on debug adapter and export.scxml routes", async () => {
    const badAdapter = await fetch(`${running.url}/api/harnesses/%E0%A4%A/debug/adapter`);
    expect(badAdapter.status).toBe(400);

    const badExport = await fetch(`${running.url}/api/automaton/%E0%A4%A/export.scxml`);
    expect(badExport.status).toBe(400);
  });

  test("stepMode validation, ReDoS / toolPattern length cap, and timeTravel integer validation", () => {
    const sq = new InteractiveStepQueue(":memory:");
    const dbg = new ClaudeStepDebugger(":memory:");
    const store = new AutomatonDebuggerStore(":memory:");
    try {
      expect(() =>
        sq.enqueuePause({
          sessionId: "s-mode",
          toolName: "Bash",
          stateId: "S0",
          reason: "bad mode",
          toolInput: {},
          stepMode: "teleport" as any,
        }),
      ).toThrow(/Invalid stepMode/i);

      const brk = sq.enqueuePause({
        sessionId: "s-mode",
        toolName: "Bash",
        stateId: "S0",
        reason: "ok",
        toolInput: {},
      });
      expect(() =>
        sq.resolveBreak(brk.breakId, "approve", { stepMode: "teleport" as any }),
      ).toThrow(/Invalid stepMode/i);

      // ReDoS nested quantifier and >256-char pattern rejected
      expect(() =>
        dbg.addRule({ toolPattern: "(a+)+$", action: "deny", reason: "redos" }),
      ).toThrow(/ReDoS/i);
      expect(() =>
        dbg.addRule({ toolPattern: "a".repeat(257), action: "deny", reason: "too long" }),
      ).toThrow(/256/);

      // timeTravel rejects negative, NaN, and non-integer stepIndex
      const aut = store.listAutomatons()[0]!;
      expect(() => store.timeTravel(aut.automatonId, -1)).toThrow(/Invalid stepIndex/i);
      expect(() => store.timeTravel(aut.automatonId, Number.NaN)).toThrow(/Invalid stepIndex/i);
      expect(() => store.timeTravel(aut.automatonId, 1.5)).toThrow(/Invalid stepIndex/i);
    } finally {
      store.close();
      dbg.close();
      sq.close();
    }
  });

  test("renderLivestreamHtml canonicalizes baseUrl origin and rejects non-http(s) protocols", () => {
    expect(() => renderLivestreamHtml("javascript:alert(1)")).toThrow(/protocol/i);
    const html = renderLivestreamHtml("http://127.0.0.1:4129/evil?a=1#frag");
    expect(html).toContain('src="http://127.0.0.1:4129/"');
    expect(html).toContain('url: "http://127.0.0.1:4129/"');
    expect(html).not.toContain("/evil");
  });

  test("UiLivestreamHub uses 2-strike backpressure tracking before evicting a client", () => {
    const hub = new UiLivestreamHub(publicDir);
    try {
      let closed = false;
      const fakeCtrl = {
        desiredSize: 0,
        enqueue: () => {},
        close: () => {
          closed = true;
        },
      } as unknown as ReadableStreamDefaultController<Uint8Array>;
      (hub as any).clients.add(fakeCtrl);

      hub.broadcast("test", { n: 1 });
      expect((hub as any).clients.has(fakeCtrl)).toBe(true);
      expect(closed).toBe(false);

      hub.broadcast("test", { n: 2 });
      expect((hub as any).clients.has(fakeCtrl)).toBe(false);
      expect(closed).toBe(true);
    } finally {
      hub.close();
    }
  });

  test("runCommandBounded drains large stdout/stderr immediately without pipe deadlock", async () => {
    const cmd = [
      process.execPath,
      "-e",
      "process.stdout.write('x'.repeat(300000)); process.stderr.write('y'.repeat(100000));",
    ];
    const res = await runCommandBounded(cmd, { cwd: WORKSPACE_ROOT, timeoutMs: 8000 });
    expect(res.ok).toBe(true);
    expect(res.timedOut).toBe(false);
    expect(res.stdout.length).toBe(300000);
    expect(res.stderr.length).toBe(100000);
    expect(res.durationMs).toBeLessThan(7000);
  }, 15_000);

  test("runCommandBounded resolves missing CLIs in a child process without blocking the event loop", async () => {
    if (process.platform === "win32") return;
    const originalPath = process.env.PATH ?? "";
    process.env.PATH = Array.from({ length: 4000 }, (_, i) => `/nonexistent/moore-path-${i}`).join(":");
    try {
      let timerDelayMs: number | null = null;
      const started = performance.now();
      setTimeout(() => {
        timerDelayMs = performance.now() - started;
      }, 5);
      const res = await runCommandBounded(["moore-missing-cli-probe-xyz", "--version"], {
        cwd: WORKSPACE_ROOT,
        timeoutMs: 10_000,
      });
      expect(res.ok).toBe(false);
      expect(res.timedOut).toBe(false);
      expect(res.notFound).toBe(true);
      // With a parent-process PATH scan the timer cannot fire until the scan finishes;
      // the child-process lookup leaves the event loop free while `env` searches PATH.
      expect(timerDelayMs).not.toBeNull();
      expect(timerDelayMs!).toBeLessThan(500);
    } finally {
      process.env.PATH = originalPath;
    }
  }, 20_000);

  test("causalCutSeq persists across restart in debugger_meta and shared Database stores do not close shared handle", () => {
    const causalDb = join(tempDir, "causal-restart.sqlite");
    const first = new ClaudeStepDebugger(causalDb);
    try {
      expect(first.nextCausalCutSeq()).toBe(1);
      expect(first.nextCausalCutSeq()).toBe(2);
    } finally {
      first.close();
    }
    const second = new ClaudeStepDebugger(causalDb);
    try {
      expect(second.getCurrentCausalCutSeq()).toBe(2);
      expect(second.nextCausalCutSeq()).toBe(3);
    } finally {
      second.close();
    }

    const sharedPath = join(tempDir, "shared-handle.sqlite");
    const shared = new Database(sharedPath);
    try {
      const dbg = new ClaudeStepDebugger(shared);
      const store = new AutomatonDebuggerStore(shared);
      const tm = new AutomatonTimeMachine(shared);
      const sq = new InteractiveStepQueue(shared);
      expect(dbg.nextCausalCutSeq()).toBe(1);
      dbg.close();
      store.close();
      tm.close();
      sq.close();
      const row = shared.query("SELECT COUNT(*) AS c FROM debugger_meta").get() as { c: number };
      expect(row.c).toBe(1);
      expect(shared.query("SELECT COUNT(*) AS c FROM debugger_automatons").get()).toBeTruthy();
    } finally {
      shared.close(false);
    }
  });

  test("discoverHarnesses coalesces concurrent refresh=1 calls onto one in-flight run", async () => {
    clearDiscoveryCache();
    const [a, b] = await Promise.all([
      discoverHarnesses({ refresh: true, includeVersions: false }),
      discoverHarnesses({ refresh: true, includeVersions: false }),
    ]);
    expect(a).toBe(b);
    expect(a.cached).toBe(false);
    clearDiscoveryCache();
  }, 60_000);

  test("step.pauseAndWait aborts fail-closed, pre-block sync has causalCutSeq, and post-sync targets explicit automatonId", async () => {
    const sq = new InteractiveStepQueue(":memory:");
    const dbg = new ClaudeStepDebugger(":memory:");
    const store = new AutomatonDebuggerStore(":memory:");
    const tm = new AutomatonTimeMachine(":memory:");
    const broadcasts: Array<{ event: string; payload: any }> = [];
    const fakeHub = {
      broadcast: (event: string, payload: unknown) => broadcasts.push({ event, payload }),
    } as any;
    const ctx = {
      store,
      timeMachine: tm,
      stepQueue: sq,
      stepDebugger: dbg,
      livestreamHub: fakeHub,
      workspaceRoot: WORKSPACE_ROOT,
    };
    try {
      const originalId = store.listAutomatons()[0]!.automatonId;
      await new Promise((r) => setTimeout(r, 15));
      store.compileStructuredAndSave({
        name: "Target Sync Machine",
        machineKind: "moore",
        initialState: "T0",
        states: [
          { id: "T0", label: "T0", kind: "initial", output: "0", description: "", breakpointTools: [] },
          { id: "T1", label: "T1", kind: "accept", output: "1", description: "", breakpointTools: [] },
        ],
        transitions: [{ from: "T0", to: "T1", event: "go", breakpoint: false }],
      });
      const newestId = store.listAutomatons()[0]!.automatonId;
      expect(newestId).not.toBe(originalId);

      const controller = new AbortController();
      const waitPromise = dispatchSymmetricCommand(
        { ...ctx, signal: controller.signal },
        {
          verb: "step.pauseAndWait",
          origin: "cli",
          args: { sessionId: "s-abort", automatonId: originalId, timeoutMs: 30_000 },
        },
      );
      await new Promise((r) => setTimeout(r, 40));
      expect(sq.listBreaks(true, 10).length).toBe(1);
      controller.abort();
      const out = (await waitPromise) as any;
      expect(out.timedOut).toBe(true);
      expect(out.break.status).toBe("denied");
      expect(sq.listBreaks(true, 10).length).toBe(0);

      const preBlock = broadcasts.find((b) => b.event === "state-sync" && b.payload.verb === "step.pause");
      expect(preBlock).toBeTruthy();
      expect(typeof preBlock!.payload.causalCutSeq).toBe("number");
      const postBlock = broadcasts.find((b) => b.event === "state-sync" && b.payload.verb === "step.pauseAndWait");
      expect(postBlock).toBeTruthy();
      expect(postBlock!.payload.automatonId).toBe(originalId);
    } finally {
      sq.close();
      dbg.close();
      store.close();
      tm.close();
    }
  });

  test("POST /api/breakpoints routes through symmetric dispatch with causalCutSeq", async () => {
    const res = await fetch(`${running.url}/api/breakpoints`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://127.0.0.1:4129", ...running.authHeaders },
      body: JSON.stringify({ toolPattern: "^Read$", action: "pause", reason: "symmetric breakpoint test" }),
    });
    expect(res.status).toBe(201);
    const seq = Number(res.headers.get("x-causal-cut-seq"));
    expect(seq).toBeGreaterThan(0);
    const body = (await res.json()) as { ok: boolean; rule: { enabled: boolean; ruleId: string }; causalCutSeq: number };
    expect(body.ok).toBe(true);
    expect(body.rule.enabled).toBe(true);
    expect(body.causalCutSeq).toBe(seq);
  });

  test("UiLivestreamHub removes abort listeners when evicting a client", () => {
    const hub = new UiLivestreamHub(publicDir);
    try {
      const ac = new AbortController();
      const res = hub.createSseResponse({}, ac.signal);
      expect(res.status).toBe(200);
      expect((hub as any).clients.size).toBe(1);
      expect((hub as any).abortCleanups.size).toBe(1);
      ac.abort();
      expect((hub as any).clients.size).toBe(0);
      expect((hub as any).abortCleanups.size).toBe(0);
      ac.abort();
      expect((hub as any).abortCleanups.size).toBe(0);
    } finally {
      hub.close();
    }
  });
});
