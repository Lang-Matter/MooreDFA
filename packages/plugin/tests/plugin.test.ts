import { afterEach, describe, expect, test } from "bun:test";
import plugin from "../opencode/index.ts";

const originalEnv = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
}

afterEach(() => restoreEnv());

function fakeCtx() {
  const hooks = new Map<string, (event: any) => any>();
  return {
    hooks,
    ctx: {
      location: { directory: "C:/workspace/project" },
      session: {
        hook: async (name: string, cb: (event: any) => any) => {
          hooks.set(`session:${name}`, cb);
        },
      },
      tool: {
        hook: async (name: string, cb: (event: any) => any) => {
          hooks.set(`tool:${name}`, cb);
        },
      },
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("OpenCode plugin contract", () => {
  test("exports default { id, setup }", () => {
    expect(plugin.id).toBe("moore-automaton");
    expect(typeof plugin.setup).toBe("function");
  });

  test("registers observation hooks and forwards events to the sidecar", async () => {
    const received: any[] = [];
    const stub = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const body = await req.json();
        received.push({ path: new URL(req.url).pathname, body });
        return Response.json({ ok: true, accepted: true });
      },
    });
    try {
      process.env.MOORE_SIDECAR_URL = `http://127.0.0.1:${stub.port}`;
      process.env.MOORE_SIDECAR_AUTOSTART = "0";
      delete process.env.MOORE_OPENCODE_DISABLED;
      const { hooks, ctx } = fakeCtx();
      await plugin.setup(ctx as any);
      expect([...hooks.keys()].sort()).toEqual([
        "session:experimental.idle",
        "session:prompt",
        "tool:execute.after",
      ]);

      await hooks.get("session:prompt")!({ sessionID: "ses_plugin_test", prompt: { text: "hello world" } });
      await hooks.get("tool:execute.after")!({
        sessionID: "ses_plugin_test",
        tool: "write",
        status: "completed",
        input: { path: "C:/tmp/a.ts", content: "secret-content-not-forwarded" },
      });
      // Failed tool calls are not forwarded as completed changes.
      await hooks.get("tool:execute.after")!({
        sessionID: "ses_plugin_test",
        tool: "shell",
        status: "failed",
        input: { command: "exit 1" },
      });
      await hooks.get("session:experimental.idle")!({ properties: { sessionID: "ses_plugin_test" } });

      await waitFor(() => received.length >= 3);
      await new Promise((r) => setTimeout(r, 120));
      expect(received.length).toBe(3);
      expect(received.map((r) => r.path)).toEqual([
        "/api/opencode/event",
        "/api/opencode/event",
        "/api/opencode/event",
      ]);
      expect(received[0].body.type).toBe("prompt");
      expect(received[0].body.sessionID).toBe("ses_plugin_test");
      expect(received[1].body.type).toBe("tool.execute.after");
      expect(received[1].body.tool).toBe("write");
      expect(JSON.stringify(received[1].body)).not.toContain("secret-content-not-forwarded");
      expect(received[2].body.type).toBe("session.idle");
      expect(received[2].body.sessionID).toBe("ses_plugin_test");
    } finally {
      stub.stop(true);
    }
  });

  test("MOORE_OPENCODE_DISABLED=1 registers no hooks", async () => {
    process.env.MOORE_OPENCODE_DISABLED = "1";
    const { hooks, ctx } = fakeCtx();
    await plugin.setup(ctx as any);
    expect(hooks.size).toBe(0);
  });

  test("is fail-open when the sidecar is unreachable", async () => {
    process.env.MOORE_SIDECAR_URL = "http://127.0.0.1:1";
    process.env.MOORE_SIDECAR_AUTOSTART = "0";
    delete process.env.MOORE_OPENCODE_DISABLED;
    const { hooks, ctx } = fakeCtx();
    await plugin.setup(ctx as any);
    await hooks.get("session:prompt")!({ sessionID: "ses_down", prompt: { text: "still works" } });
    await hooks.get("tool:execute.after")!({ sessionID: "ses_down", tool: "read", status: "completed", input: {} });
    await hooks.get("session:experimental.idle")!({ sessionID: "ses_down" });
    await new Promise((r) => setTimeout(r, 120));
    expect(hooks.size).toBe(3);
  });
});
