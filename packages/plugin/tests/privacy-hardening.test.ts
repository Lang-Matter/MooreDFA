import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../opencode/lib/config.ts";
import { normalizeOpenCodeEvent, SESSION_AUTOMATON_PREFIX } from "../opencode/lib/mapping.ts";
import { MooreClient } from "../opencode/lib/moore-client.ts";
import { createSidecarServer, MAX_SIDECAR_BODY_BYTES } from "../opencode/lib/sidecar.ts";
import type { CaptureFn } from "../opencode/lib/screenshots.ts";
import { appendEventLog } from "../opencode/lib/store.ts";
import { extractSlashBreakpointCommands, parseSlashBreakpointCommand } from "../../debugger/debugger-service/src/slash-breakpoints.ts";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) {
    try {
      cleanup.pop()!();
    } catch {}
  }
});

interface FakeMooreOptions {
  automatons?: Array<{ automatonId: string; name: string; currentState?: string; stepCount?: number }>;
  stealth?: boolean;
}

function startFakeMoore(opts: FakeMooreOptions = {}) {
  const calls: Array<{ verb: string; origin?: string; args: Record<string, any> }> = [];
  const slashRequests: any[] = [];
  const automatons = [...(opts.automatons ?? [])];
  let compileCounter = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname === "/api/stealth") {
        return Response.json({ ok: true, stealth: { enabled: Boolean(opts.stealth) } });
      }
      if (req.method === "GET" && url.pathname === "/api/automaton/list") {
        return Response.json({ ok: true, automatons, active: automatons[0] ?? null });
      }
      if (req.method === "POST" && url.pathname === "/api/breakpoints/command") {
        const body = await req.json();
        slashRequests.push(body);
        return Response.json({ ok: true, handled: 1, results: [], rules: [] });
      }
      if (req.method === "POST" && url.pathname === "/api/reverse/dispatch") {
        const body = (await req.json()) as { verb: string; origin?: string; args: Record<string, any> };
        calls.push({ verb: body.verb, origin: body.origin, args: body.args || {} });
        if (body.verb === "compile") {
          const automatonId = `aut-compiled-${++compileCounter}`;
          const automaton = { automatonId, name: String(body.args.name), currentState: "IDLE", stepCount: 0 };
          automatons.push(automaton);
          return Response.json({ ok: true, verb: "compile", automaton });
        }
        if (body.verb === "step") {
          const automatonId = String(body.args.automatonId);
          const existing = automatons.find((a) => a.automatonId === automatonId);
          if (!existing) return Response.json({ ok: false, error: "automaton not found" }, { status: 400 });
          existing.currentState = body.args.event === "idle" ? "IDLE" : "ACTIVE";
          existing.stepCount = (existing.stepCount ?? 0) + 1;
          return Response.json({ ok: true, verb: "step", automaton: existing });
        }
        return Response.json({ ok: true, verb: body.verb, status: "ok", automaton: null });
      }
      return Response.json({ ok: false, error: "not found" }, { status: 404 });
    },
  });
  cleanup.push(() => server.stop(true));
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    slashRequests,
    automatons,
  };
}

function fakeCapture(): CaptureFn {
  return async ({ outPath }) => {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, ONE_PIXEL_PNG);
    return { method: "test-capture", targetUrl: "http://test/moore", bytes: ONE_PIXEL_PNG.length, extraFiles: [] };
  };
}

function fakePublisher() {
  return {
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
}

function makeConfig(dataDir: string, extra: Record<string, string> = {}) {
  return loadConfig({
    MOORE_DATA_DIR: dataDir,
    MOORE_SIDECAR_HOST: "127.0.0.1",
    MOORE_SIDECAR_PORT: "0",
    MOORE_SIDECAR_AUTOSTART: "0",
    MOORE_WATCHDOG_POLL_MS: "0",
    ...extra,
  } as any);
}

describe("privacy and session parity defaults", () => {
  test("loadConfig defaults to local publishing, disabled screenshots, and no personal repo", () => {
    const defaults = loadConfig({} as any);
    expect(defaults.publishMode).toBe("local");
    expect(defaults.screenshotRepo).toBe("");
    expect(defaults.screenshotsDisabled).toBe(true);
    expect(SESSION_AUTOMATON_PREFIX).toBe("harness-session:opencode-tui:");

    const push = loadConfig({ MOORE_PUBLISH: "push", MOORE_SCREENSHOTS_DISABLED: "0" } as any);
    expect(push.publishMode).toBe("push");
    expect(push.screenshotsDisabled).toBe(false);
  });

  test("normalization redacts secrets before truncating preview while preserving newlines for raw text", () => {
    const anthropic = "sk-ant-api03-" + "A".repeat(40);
    const openai = "sk-proj-" + "B".repeat(40);
    const github = "ghp_" + "C".repeat(36);
    const bearer = "Bearer tok_abcdefghijklmnopqrstuvwxyz";
    const normalized = normalizeOpenCodeEvent({
      type: "prompt",
      sessionID: "ses_redact",
      text: `/breakpoint Bash pause before shell\n${anthropic}\n${openai}\n${github}\n${bearer}`,
    });
    expect(normalized.textRaw).toContain("\n");
    expect(normalized.textRaw).not.toContain(anthropic);
    expect(normalized.textRaw).not.toContain(openai);
    expect(normalized.textRaw).not.toContain(github);
    expect(normalized.textRaw).not.toContain("tok_abcdefghijklmnopqrstuvwxyz");
    expect(normalized.textRaw).toContain("[REDACTED:ANTHROPIC_KEY]");
    expect(normalized.textRaw).toContain("[REDACTED:OPENAI_KEY]");
    expect(normalized.textRaw).toContain("[REDACTED:GITHUB_TOKEN]");
    expect(normalized.textRaw).toContain("[REDACTED:BEARER]");
    expect(normalized.textPreview).not.toContain(anthropic);
  });
});

describe("sidecar loopback guards and privacy", () => {
  test("rejects foreign Host headers with 403 and oversized bodies with 413 while accepting loopback", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-privacy-host-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const fakeMoore = startFakeMoore();
    const config = makeConfig(dataDir, { MOORE_BASE_URL: fakeMoore.url, MOORE_SCREENSHOTS_DISABLED: "1" });
    const handle = createSidecarServer(config, {
      moore: new MooreClient(fakeMoore.url, 3000),
      capture: fakeCapture(),
      publisher: fakePublisher() as any,
    });
    cleanup.push(() => handle.stop());

    const evilHost = await fetch(`${handle.url}/health`, { headers: { host: "evil.example" } });
    expect(evilHost.status).toBe(403);
    const evilHostPost = await fetch(`${handle.url}/api/opencode/event`, {
      method: "POST",
      headers: { "content-type": "application/json", host: "evil.example" },
      body: JSON.stringify({ type: "prompt", sessionID: "ses_evil_host", text: "hi" }),
    });
    expect(evilHostPost.status).toBe(403);

    const allowedLocalhost = await fetch(`${handle.url}/health`, { headers: { host: `localhost:${handle.port}` } });
    expect(allowedLocalhost.status).toBe(200);
    const allowedLoopback = await fetch(`${handle.url}/health`, { headers: { host: `127.0.0.1:${handle.port}` } });
    expect(allowedLoopback.status).toBe(200);

    const oversizedBody = JSON.stringify({
      type: "prompt",
      sessionID: "ses_big",
      text: "x".repeat(MAX_SIDECAR_BODY_BYTES + 64),
    });
    expect(oversizedBody.length).toBeGreaterThan(MAX_SIDECAR_BODY_BYTES);
    const oversize = await fetch(`${handle.url}/api/opencode/event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: oversizedBody,
    });
    expect(oversize.status).toBe(413);
  });

  test("redacts secrets before writing events.ndjson previews and preserves multiline /breakpoint boundaries", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-privacy-redact-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const fakeMoore = startFakeMoore();
    const config = makeConfig(dataDir, {
      MOORE_BASE_URL: fakeMoore.url,
      MOORE_PUBLISH: "local",
      MOORE_SCREENSHOTS_DISABLED: "0",
    });
    const handle = createSidecarServer(config, {
      moore: new MooreClient(fakeMoore.url, 3000),
      capture: fakeCapture(),
      publisher: fakePublisher() as any,
    });
    cleanup.push(() => handle.stop());

    const anthropic = "sk-ant-api03-" + "D".repeat(40);
    const openai = "sk-proj-" + "E".repeat(40);
    const github = "ghp_" + "F".repeat(36);
    const bearerToken = "Bearer tok_supersecrettokenvalue";
    const multiline = `/breakpoint Bash pause before shell\n${anthropic} ${openai} ${github} ${bearerToken}\nline two prose {"input":"do-not-merge"}`;
    const res = await handle.processEvent({
      type: "prompt",
      sessionID: "ses_redact_log",
      eventId: "evt-redact-1",
      text: multiline,
    });
    expect(res.ok).toBe(true);
    expect(fakeMoore.calls.some((c) => c.verb === "step" && c.origin === "opencode")).toBe(true);

    const events = fs.readFileSync(path.join(dataDir, "events.ndjson"), "utf8");
    expect(events).not.toContain(anthropic);
    expect(events).not.toContain(openai);
    expect(events).not.toContain(github);
    expect(events).not.toContain("tok_supersecrettokenvalue");
    expect(events).toContain("[REDACTED:ANTHROPIC_KEY]");
    expect(events).toContain("[REDACTED:BEARER]");

    expect(fakeMoore.slashRequests.length).toBe(1);
    const forwarded = String(fakeMoore.slashRequests[0].command);
    expect(fakeMoore.slashRequests[0].origin).toBe("opencode");
    expect(forwarded).toContain("\n");
    expect(forwarded).toContain("line two prose");
    const commands = extractSlashBreakpointCommands(forwarded);
    expect(commands).toEqual(["/breakpoint Bash pause before shell"]);
    const parsed = parseSlashBreakpointCommand(commands[0]!);
    expect(parsed.reason).toBe("before shell");
    expect(parsed.mutatedInput).toBeUndefined();
  });

  test("store event logging redacts secrets in any serialized record", () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-privacy-store-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    appendEventLog(dataDir, { kind: "test", textPreview: "Authorization: Bearer top_secret_token_value" });
    const line = fs.readFileSync(path.join(dataDir, "events.ndjson"), "utf8");
    expect(line).toContain("[REDACTED:BEARER]");
    expect(line).not.toContain("top_secret_token_value");
  });

  test("reuses an existing harness-session automaton by name instead of compiling a duplicate", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-privacy-reuse-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const sessionID = "ses_reuse_existing";
    const name = `${SESSION_AUTOMATON_PREFIX}${sessionID}`;
    const fakeMoore = startFakeMoore({
      automatons: [{ automatonId: "aut-existing-session", name, currentState: "ACTIVE", stepCount: 4 }],
    });
    const config = makeConfig(dataDir, { MOORE_BASE_URL: fakeMoore.url, MOORE_SCREENSHOTS_DISABLED: "0" });
    const handle = createSidecarServer(config, {
      moore: new MooreClient(fakeMoore.url, 3000),
      capture: fakeCapture(),
      publisher: fakePublisher() as any,
    });
    cleanup.push(() => handle.stop());

    const result = await handle.processEvent({ type: "prompt", sessionID, text: "reuse me" });
    expect(result.ok).toBe(true);
    expect(fakeMoore.calls.filter((c) => c.verb === "compile").length).toBe(0);
    const step = fakeMoore.calls.find((c) => c.verb === "step");
    expect(step?.args.automatonId).toBe("aut-existing-session");
    const state = JSON.parse(fs.readFileSync(path.join(dataDir, "sessions", `${sessionID}.json`), "utf8"));
    expect(state.automatonId).toBe("aut-existing-session");
    expect(state.automatonName).toBe(name);
  });
});
