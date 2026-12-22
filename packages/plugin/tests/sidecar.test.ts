// windows-hide-guard: exempt-test-fixture
import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig } from "../opencode/lib/config.ts";
import { MooreClient } from "../opencode/lib/moore-client.ts";
import { createSidecarServer } from "../opencode/lib/sidecar.ts";
import type { CaptureFn } from "../opencode/lib/screenshots.ts";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);

function git(args: string[], cwd: string) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  return (res.stdout || "").trim();
}

function prepareScreenshotsRepo(dataDir: string): { repoDir: string; remoteDir: string } {
  const remoteDir = path.join(dataDir, "test-remote.git");
  const repoDir = path.join(dataDir, "screenshots-repo");
  fs.mkdirSync(remoteDir, { recursive: true });
  git(["init", "--bare", "-b", "main"], remoteDir);
  const seed = path.join(dataDir, "seed");
  fs.mkdirSync(seed, { recursive: true });
  git(["init", "-b", "main"], seed);
  git(["config", "user.name", "test"], seed);
  git(["config", "user.email", "test@example.com"], seed);
  fs.writeFileSync(path.join(seed, "README.md"), "# test screenshots\n", "utf8");
  fs.mkdirSync(path.join(seed, "sessions"), { recursive: true });
  fs.writeFileSync(path.join(seed, "sessions", "index.md"), "# Sessions\n", "utf8");
  git(["add", "."], seed);
  git(["commit", "-m", "seed"], seed);
  git(["remote", "add", "origin", remoteDir], seed);
  git(["push", "-u", "origin", "main"], seed);
  git(["clone", "--branch", "main", remoteDir, repoDir], dataDir);
  return { repoDir, remoteDir };
}

interface FakeMoore {
  url: string;
  calls: Array<{ verb: string; args: Record<string, any> }>;
  automatons: Map<string, { automatonId: string; name: string; currentState: string; stepCount: number }>;
  stop: () => void;
}

function startFakeMoore(): FakeMoore {
  const calls: Array<{ verb: string; args: Record<string, any> }> = [];
  const automatons = new Map<string, { automatonId: string; name: string; currentState: string; stepCount: number }>();
  const transitions: Record<string, Record<string, string>> = {
    IDLE: { prompt: "ACTIVE", idle: "IDLE" },
    ACTIVE: { prompt: "ACTIVE", tool: "ACTIVE", idle: "IDLE", complete: "DONE" },
  };
  let counter = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname === "/api/reverse/dispatch") {
        const body = (await req.json()) as { verb: string; args: Record<string, any> };
        calls.push({ verb: body.verb, args: body.args || {} });
        if (body.verb === "compile") {
          const id = `aut-test-${++counter}`;
          const aut = { automatonId: id, name: String(body.args.name || "unnamed"), currentState: "IDLE", stepCount: 0 };
          automatons.set(id, aut);
          return Response.json({ ok: true, verb: "compile", automaton: aut });
        }
        if (body.verb === "step") {
          const aut = automatons.get(String(body.args.automatonId));
          if (!aut) return Response.json({ ok: false, error: "automaton not found" }, { status: 400 });
          const event = String(body.args.event || "");
          const next = transitions[aut.currentState]?.[event] ?? aut.currentState;
          const updated = { ...aut, currentState: next, stepCount: aut.stepCount + 1 };
          automatons.set(aut.automatonId, updated);
          return Response.json({ ok: true, verb: "step", automaton: updated });
        }
        return Response.json({ ok: true, verb: body.verb, status: "ok", automaton: null });
      }
      if (url.pathname === "/api/automaton/list") {
        return Response.json({ ok: true, automatons: [...automatons.values()], active: automatons.values().next().value ?? null });
      }
      return Response.json({ ok: false, error: "not found" }, { status: 404 });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    automatons,
    stop: () => server.stop(true),
  };
}

async function waitForProcessed(sidecarUrl: string, sessionID: string, minCaptures: number, timeoutMs = 60000) {
  const start = Date.now();
  for (;;) {
    const status = (await fetch(`${sidecarUrl}/api/status`).then((r) => r.json())) as any;
    const session = status.sessions?.find((s: any) => s.sessionID === sessionID);
    if (session && session.captures >= minCaptures && status.queueDepth === 0) return { status, session };
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timeout waiting for ${sessionID} captures>=${minCaptures}; status=${JSON.stringify(status)}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) {
    try {
      cleanup.pop()!();
    } catch {}
  }
});

describe("sidecar end-to-end (hermetic)", () => {
  test("models a session as a Moore automaton, captures every change, and pushes to the screenshot repo", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-sidecar-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    prepareScreenshotsRepo(dataDir);
    // Decoy state file outside sessions/ to prove /api/opencode/drive cannot traverse to it.
    fs.writeFileSync(
      path.join(dataDir, "outside.json"),
      JSON.stringify({ schemaVersion: 1, sessionID: "outside", automatonId: "aut-SECRET-READ-OUTSIDE", automatonName: "x", captures: [] }),
      "utf8",
    );
    const fakeMoore = startFakeMoore();
    cleanup.push(fakeMoore.stop);

    const config = loadConfig({
      MOORE_DATA_DIR: dataDir,
      MOORE_SIDECAR_HOST: "127.0.0.1",
      MOORE_SIDECAR_PORT: "0",
      MOORE_BASE_URL: fakeMoore.url,
      MOORE_PUBLISH: "push",
      MOORE_SCREENSHOT_REPO: "test/opencode-moore-session-photos",
      MOORE_SCREENSHOT_BRANCH: "main",
      MOORE_CAPTURE_MODE: "moore",
      MOORE_SCREENSHOTS_DISABLED: "0",
      MOORE_SIDECAR_AUTOSTART: "0",
    } as any);

    const captureModes: string[] = [];
    const fakeCapture: CaptureFn = async ({ outPath, mode }) => {
      captureModes.push(mode);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, ONE_PIXEL_PNG);
      return { method: "test-capture", targetUrl: "http://test/moore", bytes: ONE_PIXEL_PNG.length, extraFiles: [] };
    };

    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 11, 20, 16, 20, 0) + tick++ * 1000);
    const handle = createSidecarServer(config, {
      moore: new MooreClient(fakeMoore.url, 3000),
      capture: fakeCapture,
      now,
    });
    cleanup.push(handle.stop);

    const health = await fetch(`${handle.url}/health`).then((r) => r.json());
    expect(health.ok).toBe(true);
    expect(health.service).toBe("moore-automaton-opencode-sidecar");

    const sessionID = "ses_test_sidecar";
    const events = [
      { type: "prompt", sessionID, text: "hello" },
      { type: "tool.execute.after", sessionID, tool: "write", payload: { path: "a.ts" } },
      { type: "session.idle", sessionID },
    ];
    for (const ev of events) {
      const res = await fetch(`${handle.url}/api/opencode/event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ev),
      });
      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.accepted).toBe(true);
      await new Promise((r) => setTimeout(r, 30));
    }

    const { status, session } = await waitForProcessed(handle.url, sessionID, 3);
    expect(session.state).toBe("IDLE");
    expect(session.stepCount).toBe(3);
    expect(session.sequence).toBe(3);
    expect(session.captures).toBe(3);

    const compileCalls = fakeMoore.calls.filter((c) => c.verb === "compile");
    const stepCalls = fakeMoore.calls.filter((c) => c.verb === "step");
    expect(compileCalls.length).toBe(1);
    expect(compileCalls[0].args.name).toBe("harness-session:opencode-tui:ses_test_sidecar");
    expect(stepCalls.map((c) => c.args.event)).toEqual(["prompt", "tool", "idle"]);
    expect(new Set(stepCalls.map((c) => c.args.automatonId)).size).toBe(1);

    const model = [...fakeMoore.automatons.values()][0];
    expect(model.name).toBe("harness-session:opencode-tui:ses_test_sidecar");
    expect(model.currentState).toBe("IDLE");
    expect(model.stepCount).toBe(3);

    const stateFile = path.join(dataDir, "sessions", `${sessionID}.json`);
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    expect(state.captures.length).toBe(3);
    expect(state.captures.map((c: any) => c.moore.state)).toEqual(["ACTIVE", "ACTIVE", "IDLE"]);
    expect(state.captures.map((c: any) => c.sequence)).toEqual([1, 2, 3]);
    expect(state.captures[0].repo.pushed).toBe(true);

    const repoDir = path.join(dataDir, "screenshots-repo");
    const remoteDir = path.join(dataDir, "test-remote.git");
    const sessionDir = path.join(repoDir, "sessions", sessionID);
    const pngs = fs.readdirSync(sessionDir).filter((f) => f.endsWith(".png"));
    expect(pngs.length).toBe(3);
    const metadata = JSON.parse(fs.readFileSync(path.join(sessionDir, "metadata.json"), "utf8"));
    expect(metadata.sessionID).toBe(sessionID);
    expect(metadata.screenshots.length).toBe(3);
    expect(metadata.screenshots[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(metadata.screenshots[0].repo).toEqual({ name: "test/opencode-moore-session-photos", branch: "main" });
    expect(metadata.screenshots[0].extraFiles).toEqual([]);
    expect(metadata.screenshots[2].moore.state).toBe("IDLE");
    const indexMd = fs.readFileSync(path.join(sessionDir, "index.md"), "utf8");
    expect(indexMd).toContain("![capture 1");
    expect(indexMd).toContain("ACTIVE");
    expect(fs.readFileSync(path.join(repoDir, "sessions", "index.md"), "utf8")).toContain(sessionID);
    const remoteHead = git(["rev-parse", "refs/heads/main"], remoteDir);
    const localHead = git(["rev-parse", "HEAD"], repoDir);
    expect(remoteHead).toBe(localHead);
    const commitCount = Number(git(["rev-list", "--count", "HEAD"], repoDir));
    expect(commitCount).toBeGreaterThanOrEqual(4);

    // Second session gets its own automaton while the first keeps its state.
    const otherID = "ses_other_session";
    const res2 = await fetch(`${handle.url}/api/opencode/event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "prompt", sessionID: otherID, text: "second" }),
    });
    expect(res2.status).toBe(202);
    await waitForProcessed(handle.url, otherID, 1);
    expect(fakeMoore.automatons.size).toBe(2);
    const first = [...fakeMoore.automatons.values()].find((a) => a.name === "harness-session:opencode-tui:ses_test_sidecar")!;
    expect(first.currentState).toBe("IDLE");
    expect(first.stepCount).toBe(3);
    const second = [...fakeMoore.automatons.values()].find((a) => a.name === `harness-session:opencode-tui:${otherID}`)!;
    expect(second.currentState).toBe("ACTIVE");
    expect(second.stepCount).toBe(1);
    expect(fs.existsSync(path.join(repoDir, "sessions", otherID, "metadata.json"))).toBe(true);

    // Manual capture does not step Moore but still captures.
    const before = fakeMoore.calls.filter((c) => c.verb === "step").length;
    const manual = await fetch(`${handle.url}/api/capture`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionID: otherID, reason: "manual-proof" }),
    }).then((r) => r.json());
    expect(manual.ok).toBe(true);
    expect(manual.screenshot.sequence).toBe(2);
    expect(fakeMoore.calls.filter((c) => c.verb === "step").length).toBe(before);
    expect(captureModes[captureModes.length - 1]).toBe("moore");

    // On-demand PC screenshot fallback: /api/capture accepts an explicit mode override.
    const desktopCapture = await fetch(`${handle.url}/api/capture`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionID: otherID, reason: "pc-fallback", mode: "desktop" }),
    }).then((r) => r.json());
    expect(desktopCapture.ok).toBe(true);
    expect(desktopCapture.screenshot.sequence).toBe(3);
    expect(captureModes[captureModes.length - 1]).toBe("desktop");

    // Reverse-drive proxy and status endpoints work.
    const proxied = await fetch(`${handle.url}/api/moore/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ verb: "status", args: {} }),
    }).then((r) => r.json());
    expect(proxied.ok).toBe(true);
    const status2 = await fetch(`${handle.url}/api/status`).then((r) => r.json());
    expect(status2.sessions.length).toBe(2);
    expect(status2.queueDepth).toBe(0);

    // Path traversal probe on /api/opencode/drive: "../outside" must be sanitized and must not load dataDir/outside.json.
    const traversal = await fetch(`${handle.url}/api/opencode/drive`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionID: "../outside", verb: "status", args: {} }),
    });
    expect(traversal.status).toBe(200);
    const lastCall = fakeMoore.calls[fakeMoore.calls.length - 1];
    expect(lastCall.args.automatonId).toBeUndefined();
    expect(JSON.stringify(lastCall.args)).not.toContain("aut-SECRET-READ-OUTSIDE");

    const badArgs = await fetch(`${handle.url}/api/opencode/drive`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionID, verb: "status", args: [] }),
    });
    expect(badArgs.status).toBe(400);

    // Loopback API hardening: content-type and Origin checks.
    const textPlain = await fetch(`${handle.url}/api/moore/dispatch`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ verb: "status", args: {} }),
    });
    expect(textPlain.status).toBe(415);
    const evilOrigin = await fetch(`${handle.url}/api/moore/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ verb: "status", args: {} }),
    });
    expect(evilOrigin.status).toBe(403);
  }, 60000);

  test("refuses to step without a compiled automaton id and recompiles after stale-id not-found", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-sidecar-guard-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const config = loadConfig({
      MOORE_DATA_DIR: dataDir,
      MOORE_SIDECAR_HOST: "127.0.0.1",
      MOORE_SIDECAR_PORT: "0",
      MOORE_PUBLISH: "local",
      MOORE_SCREENSHOTS_DISABLED: "0",
      MOORE_SIDECAR_AUTOSTART: "0",
    } as any);

    let compileCount = 0;
    let stepCount = 0;
    let compileReturnsId = false;
    let failNextStepWithNotFound = false;
    const fakeMoorea = {
      baseUrl: "http://fake",
      async dispatch(verb: string, args: Record<string, any>) {
        if (verb === "compile") {
          compileCount++;
          const automatonId = compileReturnsId ? `aut-new-${compileCount}` : null;
          return { ok: true, verb, automaton: { automatonId, name: args.name, currentState: "IDLE", stepCount: 0 } };
        }
        if (verb === "step") {
          stepCount++;
          if (failNextStepWithNotFound) {
            failNextStepWithNotFound = false;
            throw new Error(`Automaton ${args.automatonId} not found`);
          }
          return { ok: true, verb, automaton: { automatonId: args.automatonId, name: "x", currentState: args.event === "idle" ? "IDLE" : "ACTIVE", stepCount: 2 } };
        }
        return { ok: true, verb };
      },
      async listAutomatons() {
        return { ok: true };
      },
      async manifest() {
        return { ok: true };
      },
    };
    const fakePublisher = {
      async publish(input: any) {
        return {
          repo: "test/repo",
          branch: "main",
          relativeFile: `sessions/${input.sessionID}/${path.basename(input.localFile)}`,
          commit: "test-commit",
          pushed: false,
        };
      },
    };
    const fakeCapture: CaptureFn = async ({ outPath }) => {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, ONE_PIXEL_PNG);
      return { method: "test", targetUrl: "http://test", bytes: ONE_PIXEL_PNG.length, extraFiles: [] };
    };
    const handle = createSidecarServer(config, { moore: fakeMoorea as any, capture: fakeCapture, publisher: fakePublisher as any });
    cleanup.push(handle.stop);

    // Scenario A: compile returns no automatonId -> step must NOT be dispatched; screenshot still records moore failure.
    const resA = await handle.processEvent({ type: "prompt", sessionID: "ses_no_id", text: "x" });
    expect(resA.ok).toBe(true);
    expect(resA.moore?.ok).toBe(false);
    expect(String(resA.moore?.error)).toContain("no automatonId");
    expect(stepCount).toBe(0);
    const stateA = JSON.parse(fs.readFileSync(path.join(dataDir, "sessions", "ses_no_id.json"), "utf8"));
    expect(stateA.automatonId).toBeNull();
    expect(stateA.captures.length).toBe(1);

    // Scenario B: valid compile, then step returns "not found" -> stored automatonId cleared; next event recompiles.
    compileReturnsId = true;
    failNextStepWithNotFound = true;
    compileCount = 0;
    stepCount = 0;
    const resB1 = await handle.processEvent({ type: "prompt", sessionID: "ses_stale" });
    expect(resB1.moore?.ok).toBe(false);
    expect(String(resB1.moore?.error)).toContain("not found");
    const stateB1 = JSON.parse(fs.readFileSync(path.join(dataDir, "sessions", "ses_stale.json"), "utf8"));
    expect(stateB1.automatonId).toBeNull();
    expect(compileCount).toBe(1);
    expect(stepCount).toBe(1);

    const resB2 = await handle.processEvent({ type: "tool.execute.after", sessionID: "ses_stale", tool: "write" });
    expect(resB2.moore?.ok).toBe(true);
    expect(resB2.moore?.state).toBe("ACTIVE");
    const stateB2 = JSON.parse(fs.readFileSync(path.join(dataDir, "sessions", "ses_stale.json"), "utf8"));
    expect(stateB2.automatonId).toBe("aut-new-2");
    expect(compileCount).toBe(2);
    expect(stepCount).toBe(2);
    expect(stateB2.captures.length).toBe(2);
  }, 30000);

  test("per-session queues keep cross-session work concurrent, preserve per-session order, and keep /health responsive during slow publish", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-sidecar-concurrent-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const config = loadConfig({
      MOORE_DATA_DIR: dataDir,
      MOORE_SIDECAR_HOST: "127.0.0.1",
      MOORE_SIDECAR_PORT: "0",
      MOORE_PUBLISH: "local",
      MOORE_SCREENSHOTS_DISABLED: "0",
      MOORE_WATCHDOG_POLL_MS: "0",
      MOORE_SIDECAR_AUTOSTART: "0",
    } as any);

    const fakeMoore = startFakeMoore();
    cleanup.push(fakeMoore.stop);
    const publishOrder: string[] = [];
    const slowPublisher = {
      async publish(input: any) {
        if (input.sessionID === "ses_slow") {
          await new Promise((r) => setTimeout(r, 700));
        }
        publishOrder.push(input.sessionID);
        return {
          repo: "test/repo",
          branch: "main",
          relativeFile: `sessions/${input.sessionID}/${path.basename(input.localFile)}`,
          commit: "c",
          pushed: true,
        };
      },
    };
    const fakeCapture: CaptureFn = async ({ outPath }) => {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, ONE_PIXEL_PNG);
      return { method: "test", targetUrl: "http://test", bytes: ONE_PIXEL_PNG.length, extraFiles: [] };
    };
    const handle = createSidecarServer(config, {
      moore: new MooreClient(fakeMoore.url, 3000),
      capture: fakeCapture,
      publisher: slowPublisher as any,
    });
    cleanup.push(handle.stop);

    // Enqueue two ordered events for the slow session, then one event for a fast session.
    const post = (body: any) =>
      fetch(`${handle.url}/api/opencode/event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post({ type: "prompt", sessionID: "ses_slow", text: "first" })).status).toBe(202);
    expect((await post({ type: "tool.execute.after", sessionID: "ses_slow", tool: "write" })).status).toBe(202);
    const tFast = Date.now();
    expect((await post({ type: "prompt", sessionID: "ses_fast", text: "fast" })).status).toBe(202);

    // /health must respond promptly while the slow session is mid-publish.
    await new Promise((r) => setTimeout(r, 80));
    const tHealth = Date.now();
    const healthRes = await fetch(`${handle.url}/health`).then((r) => r.json());
    const healthMs = Date.now() - tHealth;
    expect(healthRes.ok).toBe(true);
    expect(healthMs).toBeLessThan(500);

    // Fast session must complete without waiting for the slow session's 700ms publish.
    let fastDone = false;
    const startWait = Date.now();
    while (Date.now() - startWait < 600) {
      const status = await fetch(`${handle.url}/api/status`).then((r) => r.json());
      const fast = status.sessions?.find((s: any) => s.sessionID === "ses_fast");
      if (fast && fast.captures >= 1 && status.queueDepth > 0) {
        fastDone = true;
        expect(status.pendingBySession.ses_slow).toBeGreaterThan(0);
        // Oldest pending age must reflect the old slow session, not the freshly queued fast one.
        expect(status.oldestPendingAgeMs).toBeGreaterThanOrEqual(50);
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(fastDone).toBe(true);
    const fastMs = Date.now() - tFast;
    expect(fastMs).toBeLessThan(700);

    const { session: slow } = await waitForProcessed(handle.url, "ses_slow", 2, 15000);
    expect(slow.captures).toBe(2);
    expect(slow.sequence).toBe(2);
    expect(slow.stepCount).toBe(2);
    const slowState = JSON.parse(fs.readFileSync(path.join(dataDir, "sessions", "ses_slow.json"), "utf8"));
    expect(slowState.captures.map((c: any) => c.sequence)).toEqual([1, 2]);
    expect(slowState.captures.map((c: any) => c.eventType)).toEqual(["prompt", "tool.execute.after"]);
    // Both slow events published before the fast one finished? Order only must keep slow[0] before slow[1].
    expect(publishOrder.indexOf("ses_slow")).toBeLessThan(publishOrder.lastIndexOf("ses_slow"));
  }, 30000);
});
