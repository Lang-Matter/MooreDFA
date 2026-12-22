import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../opencode/lib/config.ts";
import { MooreClient } from "../opencode/lib/moore-client.ts";
import { createSidecarServer } from "../opencode/lib/sidecar.ts";
import type { CaptureFn } from "../opencode/lib/screenshots.ts";

describe("OpenCode sidecar stealth mode", () => {
  test("steps the session automaton but skips screenshot capture and publishing while stealth is enabled", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-sidecar-stealth-"));
    const calls: Array<{ verb: string; args: Record<string, any> }> = [];
    let captureCalls = 0;
    const fakeDebugger = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/stealth") {
          return Response.json({ ok: true, stealth: { enabled: true, updatedAt: new Date().toISOString() } });
        }
        if (req.method === "POST" && url.pathname === "/api/reverse/dispatch") {
          const body = (await req.json()) as { verb: string; args: Record<string, any> };
          calls.push({ verb: body.verb, args: body.args || {} });
          if (body.verb === "compile") {
            return Response.json({
              ok: true,
              verb: "compile",
              automaton: { automatonId: "aut-stealth", name: body.args.name, currentState: "IDLE", stepCount: 0 },
            });
          }
          if (body.verb === "step") {
            return Response.json({
              ok: true,
              verb: "step",
              automaton: { automatonId: "aut-stealth", name: "harness-session:opencode-tui:ses_stealth", currentState: "ACTIVE", stepCount: 1 },
            });
          }
          return Response.json({ ok: true, verb: body.verb });
        }
        return Response.json({ ok: false, error: "not found" }, { status: 404 });
      },
    });
    const capture: CaptureFn = async () => {
      captureCalls++;
      return { method: "test", targetUrl: "http://test", bytes: 0, extraFiles: [] };
    };
    const config = loadConfig({
      MOORE_DATA_DIR: dataDir,
      MOORE_SIDECAR_HOST: "127.0.0.1",
      MOORE_SIDECAR_PORT: "0",
      MOORE_BASE_URL: `http://127.0.0.1:${fakeDebugger.port}`,
      MOORE_SIDECAR_AUTOSTART: "0",
      MOORE_PUBLISH: "local",
      MOORE_WATCHDOG_POLL_MS: "0",
    } as any);
    const handle = createSidecarServer(config, {
      moore: new MooreClient(`http://127.0.0.1:${fakeDebugger.port}`, 3000),
      capture,
    });
    try {
      const res = await handle.processEvent({ type: "prompt", sessionID: "ses_stealth", text: "hello" });
      expect(res.ok).toBe(true);
      expect(res.stealth).toBe(true);
      expect(res.skippedCapture).toBe(true);
      expect(res.screenshot).toBeNull();
      expect(res.captureError).toBeNull();
      expect(captureCalls).toBe(0);
      expect(res.sequence).toBe(1);
      expect(calls.some((c) => c.verb === "compile")).toBe(true);
      expect(calls.some((c) => c.verb === "step" && c.args.event === "prompt")).toBe(true);
      const stateFile = path.join(dataDir, "sessions", "ses_stealth.json");
      expect(fs.existsSync(stateFile)).toBe(true);
      const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      expect(state.captures.length).toBe(0);
      expect(state.sequence).toBe(1);
      const dir = path.join(dataDir, "screenshots", "ses_stealth");
      expect(!fs.existsSync(dir) || fs.readdirSync(dir).length === 0).toBe(true);
    } finally {
      handle.stop();
      fakeDebugger.stop(true);
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
