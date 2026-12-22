import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../opencode/lib/config.ts";
import { createSidecarServer, type SidecarDeps } from "../opencode/lib/sidecar.ts";

function makeFakeMoore() {
  const calls: Array<{ verb: string; args: Record<string, unknown>; origin: string }> = [];
  let steps = 0;
  const moore = {
    baseUrl: "http://127.0.0.1:1",
    async dispatch(verb: string, args: Record<string, unknown> = {}, origin = "opencode") {
      calls.push({ verb, args, origin });
      steps += 1;
      return {
        ok: true,
        verb,
        automaton: {
          automatonId: "aut-test",
          name: String((args.name as string) || "session"),
          currentState: "ACTIVE",
          stepCount: steps,
        },
      };
    },
    async listAutomatons() {
      return { ok: true, automatons: [] };
    },
    async manifest() {
      return { ok: true };
    },
  };
  return { moore, calls };
}

describe("sidecar in-flight toolCallId tracking with tool-pair-guard", () => {
  test("tracks in-flight tool calls and repairs orphaned calls on terminal session events", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-sidecar-toolpair-"));
    const { moore } = makeFakeMoore();
    const config = loadConfig({
      MOORE_DATA_DIR: dataDir,
      MOORE_SIDECAR_HOST: "127.0.0.1",
      MOORE_SIDECAR_PORT: "0",
      MOORE_BASE_URL: "http://127.0.0.1:1",
      MOORE_SCREENSHOTS_DISABLED: "1",
    } as any);
    const deps: SidecarDeps = { moore: moore as any };
    const handle = createSidecarServer(config, deps);
    try {
      const started = await handle.processEvent({
        type: "tool.execute.before",
        sessionID: "ses_tools",
        tool: "Bash",
        toolCallId: "tc_open",
        payload: { input: { command: "ls" } },
      } as any);
      expect(started.accepted).toBe(false);
      const healthAfterStart = (await fetch(`${handle.url}/health`).then((r) => r.json())) as any;
      expect(healthAfterStart.inFlightToolCalls).toBe(1);

      await handle.processEvent({
        type: "tool.execute.before",
        sessionID: "ses_tools",
        tool: "Read",
        toolCallId: "tc_done",
        payload: { input: { file: "a.ts" } },
      } as any);
      const afterDone = await handle.processEvent({
        type: "tool.execute.after",
        sessionID: "ses_tools",
        tool: "Read",
        toolCallId: "tc_done",
      } as any);
      expect(afterDone.repairedToolPairs).toBeUndefined();
      const healthAfterComplete = (await fetch(`${handle.url}/health`).then((r) => r.json())) as any;
      expect(healthAfterComplete.inFlightToolCalls).toBe(1);

      const terminal = await handle.processEvent({
        type: "session.idle",
        sessionID: "ses_tools",
      });
      expect(terminal.repairedToolPairs).toBeDefined();
      const repaired = terminal.repairedToolPairs!;
      const serialized = JSON.stringify(repaired);
      expect(serialized).toContain('"tool_use"');
      expect(serialized).toContain('"id":"tc_open"');
      expect(serialized).toContain('"tool_result"');
      expect(serialized).toContain('"tool_use_id":"tc_open"');
      expect(serialized).toContain('"cancelled":true');
      expect(serialized).toContain('"reason":"session_idle"');
      expect(serialized).not.toContain("tc_done");

      const healthAfterTerminal = (await fetch(`${handle.url}/health`).then((r) => r.json())) as any;
      expect(healthAfterTerminal.inFlightToolCalls).toBe(0);
      expect(healthAfterTerminal.repairedToolCalls).toBe(1);
      const status = (await fetch(`${handle.url}/api/status`).then((r) => r.json())) as any;
      expect(status.repairedToolCalls).toBe(1);
      expect(status.inFlightToolCalls).toBe(0);
      const log = fs.readFileSync(path.join(dataDir, "events.ndjson"), "utf8");
      expect(log).toContain("tool-pair-repaired");

      await handle.processEvent({
        type: "tool.execute.before",
        sessionID: "ses_abort",
        tool: "Write",
        properties: { toolCallId: "tc_abort", input: { file: "b.ts" } },
      } as any);
      const aborted = await handle.processEvent({
        type: "session.aborted",
        sessionID: "ses_abort",
      });
      expect(aborted.repairedToolPairs).toBeDefined();
      const abortedJson = JSON.stringify(aborted.repairedToolPairs);
      expect(abortedJson).toContain('"tool_use_id":"tc_abort"');
      expect(abortedJson).toContain('"reason":"aborted"');
    } finally {
      handle.stop();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
