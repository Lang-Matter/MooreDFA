import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  COMMAND_ORIGINS,
  IntentGateError,
  UI_COMMAND_VERB_LIST,
  VERB_INTENT_MAP,
  evaluateIntentGate,
  isUiCommandVerb,
} from "../src/intent-gate.ts";
import { dispatchSymmetricCommand } from "../src/reverse-driver.ts";
import { AutomatonDebuggerStore } from "../src/nl-automaton-compiler.ts";
import { AutomatonTimeMachine } from "../src/automaton-time-machine.ts";
import { InteractiveStepQueue } from "../src/step-queue.ts";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import { startDebuggerServer } from "../server.ts";

const SERVICE_DIR = resolve(import.meta.dir, "..");

function extractSymmetricVerbsFromSource(): string[] {
  const source = readFileSync(join(SERVICE_DIR, "src", "reverse-driver.ts"), "utf8");
  const block = source.match(/export type SymmetricVerb\s*=([\s\S]*?);/)?.[1] ?? "";
  const verbs: string[] = [];
  const rx = /"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(block)) !== null) verbs.push(match[1]!);
  return verbs;
}

describe("IntentGate: exhaustive VERB_INTENT_MAP and origins", () => {
  test("VERB_INTENT_MAP covers every non-UI SymmetricVerb, including compile.sm", () => {
    const allVerbs = extractSymmetricVerbsFromSource();
    expect(allVerbs.length).toBeGreaterThan(60);
    expect(allVerbs).toContain("compile.sm");

    const uiVerbs = new Set<string>(UI_COMMAND_VERB_LIST);
    const nonUiVerbs = allVerbs.filter((verb) => !uiVerbs.has(verb));
    const mapKeys = Object.keys(VERB_INTENT_MAP);

    for (const verb of nonUiVerbs) {
      expect(mapKeys, `missing VERB_INTENT_MAP entry for ${verb}`).toContain(verb);
      expect((VERB_INTENT_MAP as Record<string, string>)[verb]).toBeTruthy();
    }
    for (const key of mapKeys) {
      expect(allVerbs, `VERB_INTENT_MAP has unknown verb ${key}`).toContain(key);
      expect(uiVerbs.has(key), `VERB_INTENT_MAP must exclude UI verb ${key}`).toBe(false);
    }
    expect(VERB_INTENT_MAP["compile.sm"]).toBe("mutate");
    expect(VERB_INTENT_MAP["status"]).toBe("observe");
    expect(VERB_INTENT_MAP["control.run"]).toBe("control");
  });

  test("accepts opencode and slash origins alongside ui/cli/mcp/hook", () => {
    expect([...COMMAND_ORIGINS]).toEqual(["ui", "cli", "mcp", "hook", "opencode", "slash"]);
    for (const origin of COMMAND_ORIGINS) {
      const result = evaluateIntentGate({ verb: "status", origin });
      expect(result.origin).toBe(origin);
      expect(result.intent).toBe("observe");
      expect(result.readOnly).toBe(true);
    }
    expect(evaluateIntentGate({ verb: "compile.sm", origin: "opencode" }).intent).toBe("mutate");
    expect(evaluateIntentGate({ verb: "breakpoint.slash", origin: "slash" }).intent).toBe("mutate");
    expect(evaluateIntentGate({ verb: "step.wait", origin: "hook" }).intent).toBe("execute");
    expect(evaluateIntentGate({ verb: "ui.tab.set", origin: "cli" }).intent).toBe("ui");
    expect(isUiCommandVerb("ui.tab.set")).toBe(true);
    expect(isUiCommandVerb("status")).toBe(false);
  });

  test("rejects unknown verbs, invalid origins, and origin-restricted control verbs", () => {
    expect(() => evaluateIntentGate({ verb: "not.a.verb", origin: "cli" })).toThrow(IntentGateError);
    expect(() => evaluateIntentGate({ verb: "status", origin: "carrier-pigeon" })).toThrow(IntentGateError);
    expect(() => evaluateIntentGate({ verb: "", origin: "cli" })).toThrow(IntentGateError);
    for (const origin of ["hook", "opencode", "slash"] as const) {
      expect(() => evaluateIntentGate({ verb: "control.run", origin })).toThrow(IntentGateError);
    }
    expect(evaluateIntentGate({ verb: "control.run", origin: "ui" }).intent).toBe("control");
  });

  test("dispatchSymmetricCommand runs evaluateIntentGate before the verb switch", async () => {
    const dir = mkdtempSync(join(tmpdir(), "i82-intent-dispatch-"));
    const dbPath = join(dir, "intent.sqlite");
    const store = new AutomatonDebuggerStore(dbPath);
    const timeMachine = new AutomatonTimeMachine(dbPath);
    const stepQueue = new InteractiveStepQueue(dbPath);
    const stepDebugger = new ClaudeStepDebugger(dbPath);
    const ctx = { store, timeMachine, stepQueue, stepDebugger, workspaceRoot: dir };
    try {
      const ok = await dispatchSymmetricCommand(ctx, { verb: "status", origin: "opencode" });
      expect(ok.ok).toBe(true);
      expect((ok as { intent?: string }).intent).toBe("observe");
      expect(ok.origin).toBe("opencode");

      let unknownError: unknown = null;
      try {
        await dispatchSymmetricCommand(ctx, { verb: "bogus.verb" as any, origin: "cli" });
      } catch (err) {
        unknownError = err;
      }
      expect(unknownError).toBeInstanceOf(IntentGateError);

      let originError: unknown = null;
      try {
        await dispatchSymmetricCommand(ctx, { verb: "status", origin: "bogus-origin" as any });
      } catch (err) {
        originError = err;
      }
      expect(originError).toBeInstanceOf(IntentGateError);

      let controlError: unknown = null;
      try {
        await dispatchSymmetricCommand(ctx, { verb: "control.run", origin: "slash" });
      } catch (err) {
        controlError = err;
      }
      expect(controlError).toBeInstanceOf(IntentGateError);
    } finally {
      stepQueue.close();
      timeMachine.close();
      stepDebugger.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("POST /api/reverse/dispatch maps IntentGateError to HTTP 403", async () => {
    const dir = mkdtempSync(join(tmpdir(), "i82-intent-http-"));
    const running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: SERVICE_DIR,
      dbPath: join(dir, "debugger.sqlite"),
    });
    try {
      const call = (body: unknown) =>
        fetch(`${running.url}/api/reverse/dispatch`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: running.url,
            ...running.authHeaders,
          },
          body: JSON.stringify(body),
        });
      const unknown = await call({ verb: "bogus.verb", origin: "cli", args: {} });
      expect(unknown.status).toBe(403);
      const restricted = await call({ verb: "control.run", origin: "slash", args: {} });
      expect(restricted.status).toBe(403);
      const invalidOrigin = await call({ verb: "status", origin: "wat", args: {} });
      expect(invalidOrigin.status).toBe(403);

      const accepted = await call({ verb: "status", origin: "opencode", args: {} });
      expect(accepted.status).toBe(200);
      const payload = (await accepted.json()) as { ok: boolean; intent?: string; origin?: string };
      expect(payload.ok).toBe(true);
      expect(payload.intent).toBe("observe");
      expect(payload.origin).toBe("opencode");
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
