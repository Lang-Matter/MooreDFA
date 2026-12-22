// windows-hide-guard: exempt-test-fixture
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";
import { REQUIRED_HARNESS_DEBUG_IDS, findEventMapping, eventKey } from "../src/harness-debug-adapters.ts";

const REQUIRED_IDS = [
  "opencode-tui",
  "opencode-gui",
  "claude-code-tui",
  "claude-gui",
  "oh-my-openagent",
  "oh-my-openagent-desktop",
  "codex-tui",
  "codex-gui",
  "antigravity-gui",
  "antigravity-tui",
];

describe("harness debug adapters (unit)", () => {
  test("eventKey normalizes camelCase and punctuation", () => {
    expect(eventKey("PreToolUse")).toBe("pre_tool_use");
    expect(eventKey("tool.execute.before")).toBe("tool_execute_before");
    expect(eventKey("gate.passed")).toBe("gate_passed");
    expect(eventKey("UserPromptSubmit")).toBe("user_prompt_submit");
  });

  test("required harness ids include the Letter C list", () => {
    for (const id of REQUIRED_IDS) expect(REQUIRED_HARNESS_DEBUG_IDS as readonly string[]).toContain(id);
  });

  test("findEventMapping resolves aliases", () => {
    const fake = {
      eventMappings: [
        { hookEvent: "PreToolUse", canonicalEvent: null, gate: true, aliases: ["pre_tool_use"] },
        { hookEvent: "UserPromptSubmit", canonicalEvent: "prompt", aliases: ["prompt"] },
      ],
    } as any;
    expect(findEventMapping(fake, "pre-tool-use")?.gate).toBe(true);
    expect(findEventMapping(fake, "PROMPT")?.canonicalEvent).toBe("prompt");
    expect(findEventMapping(fake, "unknown")).toBeNull();
  });
});

describe("harness debug adapter HTTP + sessions + gates", () => {
  let running: RunningDebuggerServer;
  let tempDir: string;
  const base = () => running.url;
  const post = async (path: string, body: unknown) =>
    fetch(base() + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...running.authHeaders },
      body: JSON.stringify(body),
    });

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "moore-harness-debug-"));
    running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(import.meta.dir, ".."),
      dbPath: join(tempDir, "debugger.sqlite"),
    });
  });

  afterAll(() => {
    running.stop();
    rmSync(tempDir, { recursive: true, force: true });
  });

  test("adapters endpoint covers every required harness with mappings, gating, install and template", async () => {
    const res = await fetch(base() + "/api/harnesses/debug/adapters");
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(true);
    expect(data.requiredHarnessIds).toEqual(REQUIRED_IDS);
    expect(data.adapters.length).toBeGreaterThanOrEqual(REQUIRED_IDS.length);
    const byId = new Map(data.adapters.map((a: any) => [a.harnessId, a]));
    for (const id of REQUIRED_IDS) {
      const adapter = byId.get(id) as any;
      expect(adapter, id).toBeTruthy();
      expect(adapter.eventMappings.length, id).toBeGreaterThan(2);
      expect(adapter.gating.supported, id).toBe(true);
      expect(adapter.gating.events.length, id).toBeGreaterThan(0);
      expect(adapter.install.steps.length, id).toBeGreaterThan(0);
      expect(adapter.template.initialState).toBe("IDLE");
      expect(adapter.template.states.length, id).toBeGreaterThan(2);
      expect(adapter.template.transitions.length, id).toBeGreaterThan(2);
      expect(adapter.capabilities.perSessionAutomaton).toBe(true);
      if (id.startsWith("opencode-")) expect(adapter.automatic).toBe(true);
      if (adapter.install.settingsFile) {
        expect(adapter.install.snippet, id).toContain("harness-debug-bridge.mjs");
        expect(adapter.install.snippet, id).toContain(`--harness ${id}`);
      }
    }
    const single = await fetch(base() + "/api/harnesses/claude-code-tui/debug/adapter");
    expect(single.status).toBe(200);
    expect(((await single.json()) as any).adapter.family).toBe("claude");
    expect((await fetch(base() + "/api/harnesses/nope/debug/adapter")).status).toBe(404);
  });

  test("every required harness gets one per-session automaton and steps mapped events", async () => {
    const adapters = ((await (await fetch(base() + "/api/harnesses/debug/adapters")).json()) as any).adapters;
    const byId = new Map(adapters.map((a: any) => [a.harnessId, a]));
    for (const harnessId of REQUIRED_IDS) {
      const adapter = byId.get(harnessId) as any;
      const mapping = adapter.eventMappings.find((m: any) => m.canonicalEvent);
      expect(mapping, harnessId).toBeTruthy();
      const first = await post("/api/harnesses/debug/event", { harnessId, sessionId: "s1", event: mapping.hookEvent });
      expect(first.status, harnessId).toBe(200);
      const body1 = (await first.json()) as any;
      expect(body1.ok).toBe(true);
      expect(body1.automaton.name).toBe(`harness-session:${harnessId}:s1`);
      expect(body1.created).toBe(true);
      expect(body1.stepped).toBe(true);
      expect(body1.automaton.currentState).toBe("ACTIVE");
      expect(body1.automaton.stepCount).toBe(1);

      const second = await post("/api/harnesses/debug/event", { harnessId, sessionId: "s1", event: mapping.hookEvent });
      const body2 = (await second.json()) as any;
      expect(body2.created).toBe(false);
      expect(body2.automatonId).toBe(body1.automatonId);

      const unknown = await post("/api/harnesses/debug/event", { harnessId, sessionId: "s1", event: "totally.unknown.event" });
      const body3 = (await unknown.json()) as any;
      expect(body3.stepped).toBe(false);
      expect(body3.mappedEvent).toBeNull();
      expect(body3.automaton.stepCount).toBe(body2.automaton.stepCount);
    }

    const sessions = (await (await fetch(base() + "/api/harnesses/debug/sessions")).json()) as any;
    expect(sessions.ok).toBe(true);
    expect(sessions.count).toBeGreaterThanOrEqual(REQUIRED_IDS.length);
    for (const harnessId of REQUIRED_IDS) {
      expect(sessions.sessions.some((s: any) => s.harnessId === harnessId && s.sessionId === "s1")).toBe(true);
    }
  });

  test("sessions are isolated in parallel and attach reuses the session automaton", async () => {
    const a = await post("/api/harnesses/debug/event", { harnessId: "claude-code-tui", sessionId: "par-a", event: "SessionStart" });
    const b = await post("/api/harnesses/debug/event", { harnessId: "claude-code-tui", sessionId: "par-b", event: "SessionStart" });
    const bodyA = (await a.json()) as any;
    const bodyB = (await b.json()) as any;
    expect(bodyA.automatonId).not.toBe(bodyB.automatonId);

    const stepA = await post("/api/harnesses/debug/event", { harnessId: "claude-code-tui", sessionId: "par-a", event: "PostToolUse", toolName: "Bash" });
    const stepped = (await stepA.json()) as any;
    expect(stepped.automaton.stepCount).toBe(2);
    const listAfter = ((await (await fetch(base() + "/api/automaton/list")).json()) as any).automatons;
    const automatonB = listAfter.find((x: any) => x.automatonId === bodyB.automatonId);
    expect(automatonB.stepCount).toBe(1);

    const attach = await post("/api/harnesses/debug/attach", { harnessId: "claude-code-tui", sessionId: "par-a" });
    const attached = (await attach.json()) as any;
    expect(attached.ok).toBe(true);
    expect(attached.created).toBe(false);
    expect(attached.automatonId).toBe(bodyA.automatonId);
    expect(attached.adapter.harnessId).toBe("claude-code-tui");

    const attachNew = await post("/api/harnesses/debug/attach", { harnessId: "claude-code-tui", sessionId: "par-new" });
    const attachedNew = (await attachNew.json()) as any;
    expect(attachedNew.created).toBe(true);
    expect(attachedNew.automaton.name).toBe("harness-session:claude-code-tui:par-new");
  });

  test("blocking gate pauses on the session automaton state (not the global active automaton) and mutates input", async () => {
    const session = await post("/api/harnesses/debug/event", { harnessId: "claude-code-tui", sessionId: "gate-a", event: "SessionStart" });
    const sessionBody = (await session.json()) as any;
    expect(sessionBody.automaton.currentState).toBe("ACTIVE");

    const other = await post("/api/automaton/compile-definition", {
      name: "Structured Moore Machine",
      machineKind: "moore",
      states: [
        { id: "Q1", kind: "initial", output: "0" },
        { id: "Q2", kind: "accept", output: "1" },
      ],
      transitions: [{ from: "Q1", to: "Q2", event: "0" }],
    });
    expect(other.status).toBe(201);

    const gatePromise = post("/api/harnesses/debug/event", {
      harnessId: "claude-code-tui",
      sessionId: "gate-a",
      event: "PreToolUse",
      toolName: "Bash",
      toolInput: { command: "echo hi" },
      blocking: true,
      timeoutMs: 5000,
    });

    let parked: any = null;
    for (let i = 0; i < 60; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const queue = (await (await fetch(base() + "/api/step/queue?paused=1")).json()) as any;
      parked = queue.breaks.find((b: any) => b.sessionId === "gate-a");
      if (parked) break;
    }
    expect(parked).toBeTruthy();
    expect(parked.stateId).toBe("ACTIVE");
    expect(parked.toolName).toBe("Bash");
    expect(parked.inputJson.command).toBe("echo hi");

    const resolved = await post("/api/step/resume", {
      breakId: parked.breakId,
      resolution: "mutate",
      mutatedInput: { dryRun: true },
    });
    expect(resolved.status).toBe(200);
    const gate = (await (await gatePromise).json()) as any;
    expect(gate.ok).toBe(true);
    expect(gate.gate).toBe(true);
    expect(gate.stepped).toBe(false);
    expect(gate.decision.continue).toBe(true);
    expect(gate.decision.breakId).toBe(parked.breakId);
    expect(gate.decision.updatedInput).toEqual({ command: "echo hi", dryRun: true });
    expect(gate.break.status).toBe("mutated");
  });

  test("non-blocking pause parks a break and timeout fails closed", async () => {
    const parkedRes = await post("/api/harnesses/debug/event", {
      harnessId: "codex-tui",
      sessionId: "park-a",
      event: "PreToolUse",
      toolName: "Bash",
      pause: true,
    });
    const parkedBody = (await parkedRes.json()) as any;
    expect(parkedBody.decision.continue).toBe(true);
    expect(parkedBody.decision.breakId).toBeTruthy();
    expect(parkedBody.break.status).toBe("paused");
    await post("/api/step/resume", { breakId: parkedBody.decision.breakId, resolution: "deny" });

    const started = Date.now();
    const timeoutRes = await post("/api/harnesses/debug/event", {
      harnessId: "codex-tui",
      sessionId: "timeout-a",
      event: "PreToolUse",
      toolName: "Bash",
      toolInput: { command: "echo slow" },
      blocking: true,
      timeoutMs: 120,
    });
    const timeoutBody = (await timeoutRes.json()) as any;
    expect(Date.now() - started).toBeGreaterThanOrEqual(80);
    expect(timeoutBody.decision.continue).toBe(false);
    expect(timeoutBody.decision.stopReason.toLowerCase()).toContain("timeout");
    expect(timeoutBody.break.status).toBe("denied");
  });

  test("reverse step.pause accepts automatonId and stamps that automaton's state", async () => {
    const created = await post("/api/harnesses/debug/attach", { harnessId: "antigravity-gui", sessionId: "rd-a" });
    const attached = (await created.json()) as any;
    await post("/api/harnesses/debug/event", { harnessId: "antigravity-gui", sessionId: "rd-a", event: "PreInvocation" });
    const paused = await post("/api/step/pause", {
      automatonId: attached.automatonId,
      sessionId: "rd-a",
      toolName: "run_command",
    });
    const pausedBody = (await paused.json()) as any;
    expect(pausedBody.ok).toBe(true);
    expect(pausedBody.break.stateId).toBe("ACTIVE");
  });

  test("harness-debug-bridge.mjs gates Claude hooks and forwards OMA semantic events", async () => {
    const bridgePath = join(import.meta.dir, "..", "hooks", "harness-debug-bridge.mjs");
    const blockingProc = Bun.spawn(
      [process.execPath, bridgePath, "--harness", "claude-code-tui", "--blocking", "--timeout", "5000"],
      {
        env: { ...process.env, DEBUGGER_BASE_URL: base(), DEBUGGER_TOKEN_FILE: running.tokenFile },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    blockingProc.stdin.write(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: "bridge-a",
        tool_name: "Bash",
        tool_input: { command: "echo hi" },
      }),
    );
    blockingProc.stdin.end();

    let parked: any = null;
    for (let i = 0; i < 60; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const queue = (await (await fetch(base() + "/api/step/queue?paused=1")).json()) as any;
      parked = queue.breaks.find((b: any) => b.sessionId === "bridge-a");
      if (parked) break;
    }
    expect(parked).toBeTruthy();
    await post("/api/step/resume", { breakId: parked.breakId, resolution: "approve" });
    const out = await new Response(blockingProc.stdout).text();
    const code = await blockingProc.exited;
    expect(code).toBe(0);
    const decision = JSON.parse(out.trim());
    expect(decision.continue).toBe(true);
    expect(decision.breakId).toBe(parked.breakId);

    const nonBlock = Bun.spawn([process.execPath, bridgePath, "--harness", "claude-code-tui"], {
      env: { ...process.env, DEBUGGER_BASE_URL: base(), DEBUGGER_TOKEN_FILE: running.tokenFile },
      stdin: "pipe",
      stdout: "pipe",
    });
    nonBlock.stdin.write(
      JSON.stringify({
        hook_event_name: "UserPromptSubmit",
        session_id: "bridge-a",
        prompt: "hello",
      }),
    );
    nonBlock.stdin.end();
    expect(JSON.parse((await new Response(nonBlock.stdout).text()).trim()).continue).toBe(true);
    await nonBlock.exited;

    const omaBridge = Bun.spawn([process.execPath, bridgePath, "--harness", "oh-my-openagent"], {
      env: { ...process.env, DEBUGGER_BASE_URL: base(), DEBUGGER_TOKEN_FILE: running.tokenFile },
      stdin: "pipe",
      stdout: "pipe",
    });
    omaBridge.stdin.write(
      JSON.stringify({ kind: "session.created", sid: "oma-bridge", payload: {} }),
    );
    omaBridge.stdin.end();
    expect(JSON.parse((await new Response(omaBridge.stdout).text()).trim()).continue).toBe(true);
    await omaBridge.exited;

    const sessions = (await (await fetch(base() + "/api/harnesses/debug/sessions")).json()) as any;
    const omaSession = sessions.sessions.find((s: any) => s.harnessId === "oh-my-openagent" && s.sessionId === "oma-bridge");
    expect(omaSession).toBeTruthy();
    expect(omaSession.currentState).toBe("ACTIVE");
  });

  test("background opencode session compile/step does not steal the active automaton or bump updatedAt", async () => {
    const dispatch = (body: unknown) =>
      fetch(base() + "/api/reverse/dispatch", {
        method: "POST",
        headers: { "content-type": "application/json", origin: base(), ...running.authHeaders },
        body: JSON.stringify(body),
      });

    const activeRes = await dispatch({
      verb: "compile",
      origin: "cli",
      args: {
        name: "Active User Automaton",
        naturalLanguage: "Start at IDLE. IDLE -> ACTIVE on prompt. Accept at DONE.",
      },
    });
    expect(activeRes.status).toBe(200);
    const activeBody = (await activeRes.json()) as any;
    const activeId = activeBody.automaton.automatonId as string;

    const listAfterUser = (await (await fetch(base() + "/api/automaton/list")).json()) as any;
    expect(listAfterUser.active.automatonId).toBe(activeId);

    const sessionName = "harness-session:opencode-tui:active-steal-test";
    const compileRes = await dispatch({
      verb: "compile",
      origin: "opencode",
      args: { name: sessionName, naturalLanguage: "Start at IDLE. IDLE -> ACTIVE on prompt. Accept at DONE." },
    });
    expect(compileRes.status).toBe(200);
    const compiled = (await compileRes.json()) as any;
    const sessionId = compiled.automaton.automatonId as string;
    const updatedBefore = compiled.automaton.updatedAt as string;

    const listAfterCompile = (await (await fetch(base() + "/api/automaton/list")).json()) as any;
    expect(listAfterCompile.active.automatonId).toBe(activeId);

    await new Promise((resolve) => setTimeout(resolve, 15));
    const stepRes = await dispatch({
      verb: "step",
      origin: "opencode",
      args: { automatonId: sessionId, event: "prompt", context: { origin: "opencode" } },
    });
    expect(stepRes.status).toBe(200);
    const stepBody = (await stepRes.json()) as any;
    expect(stepBody.automaton.stepCount).toBe(1);
    expect(stepBody.automaton.updatedAt).toBe(updatedBefore);

    const listAfterStep = (await (await fetch(base() + "/api/automaton/list")).json()) as any;
    expect(listAfterStep.active.automatonId).toBe(activeId);

    const sessions = (await (await fetch(base() + "/api/harnesses/debug/sessions")).json()) as any;
    expect(sessions.sessions.some((s: any) => s.harnessId === "opencode-tui" && s.sessionId === "active-steal-test")).toBe(true);
  });
});
