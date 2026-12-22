import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../opencode/lib/config.ts";
import { MooreClient } from "../opencode/lib/moore-client.ts";
import { createSidecarServer } from "../opencode/lib/sidecar.ts";
import type { CaptureFn } from "../opencode/lib/screenshots.ts";

describe("OpenCode sidecar slash breakpoints", () => {
  test("forwards /breakpoint commands from prompt events to the debugger command route", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-sidecar-slash-"));
    const slashRequests: any[] = [];
    const fakeDebugger = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/stealth") {
          return Response.json({ ok: true, stealth: { enabled: true, updatedAt: new Date().toISOString() } });
        }
        if (req.method === "POST" && url.pathname === "/api/breakpoints/command") {
          const body = await req.json();
          slashRequests.push(body);
          return Response.json({ ok: true, handled: 1, results: [], rules: [] });
        }
        if (req.method === "POST" && url.pathname === "/api/reverse/dispatch") {
          const body = (await req.json()) as { verb: string };
          if (body.verb === "compile") {
            return Response.json({ ok: true, automaton: { automatonId: "aut-slash", name: "harness-session:opencode-tui:ses_slash", currentState: "IDLE", stepCount: 0 } });
          }
          if (body.verb === "step") {
            return Response.json({ ok: true, automaton: { automatonId: "aut-slash", name: "harness-session:opencode-tui:ses_slash", currentState: "ACTIVE", stepCount: 1 } });
          }
          return Response.json({ ok: true });
        }
        return Response.json({ ok: false, error: "not found" }, { status: 404 });
      },
    });
    const capture: CaptureFn = async () => {
      throw new Error("capture should be skipped in stealth");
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
      const res = await handle.processEvent({
        type: "prompt",
        sessionID: "ses_slash",
        text: "please /breakpoint Bash pause before shell",
      });
      expect(res.ok).toBe(true);
      expect(res.stealth).toBe(true);
      expect(slashRequests.length).toBe(1);
      expect(slashRequests[0].command).toContain("/breakpoint Bash pause before shell");
      expect(slashRequests[0].origin).toBe("opencode");
    } finally {
      handle.stop();
      fakeDebugger.stop(true);
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
