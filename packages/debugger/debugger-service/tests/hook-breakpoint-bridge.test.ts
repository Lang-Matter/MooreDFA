import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import { runHookWithCausalCut } from "../src/hook-breakpoint-bridge.ts";

describe("Epoch 3: Live Hook Dry-Run Bridge with Causal Cut Sequence", () => {
  test("dry-runs standalone hook fixture and records causalCutSeq span", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-bridge-"));
    const dbg = new ClaudeStepDebugger(path.join(tmpDir, "hook.sqlite"));
    const fixtureHook = path.join(tmpDir, "mock-stop-gate.mjs");
    fs.writeFileSync(
      fixtureHook,
      `const raw = await new Response(Bun.stdin.stream()).text();\nconst input = raw.trim() ? JSON.parse(raw) : {};\nprocess.stdout.write(JSON.stringify({ continue: Boolean(input.stop_hook_active) }) + "\\n");\n`,
      "utf8",
    );
    const hookCmd = `bun "${fixtureHook}"`;

    // Allow mode when stop_hook_active=true prevents infinite stop recursion
    const res = await runHookWithCausalCut(dbg, tmpDir, {
      command: hookCmd,
      event: "Stop",
      payload: { hook_event_name: "Stop", stop_hook_active: true },
      sessionId: "epoch3-test",
    });

    expect(res.ok).toBe(true);
    expect(res.causalCutSeq).toBeGreaterThanOrEqual(1);
    expect(res.trace.timedOut).toBe(false);
    expect(res.trace.outcome).toBe("allow");
    expect(res.trace.latencyMs).toBeLessThan(4000);

    const spans = dbg.listSpans("epoch3-test", 5);
    expect(spans.length).toBe(1);
    expect(spans[0]!.toolName).toBe("hook:Stop");

    dbg.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });
});
