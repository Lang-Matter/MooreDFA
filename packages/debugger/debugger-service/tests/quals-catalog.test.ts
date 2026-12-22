import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

describe("workflow qualifying options HTTP endpoints", () => {
  let running: RunningDebuggerServer;
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "moore-quals-"));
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

  test("GET /api/quals exposes the three workflow quals in order", async () => {
    const res = await fetch(`${running.url}/api/quals`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      default: string;
      quals: Array<{ id: string; label: string; direction: string; description: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.default).toBe("objective-quality");
    expect(body.quals.map((qual) => qual.id)).toEqual(["objective-quality", "time-to-delivery", "cost"]);
    expect(body.quals.map((qual) => qual.direction)).toEqual(["higher", "lower", "lower"]);
    for (const qual of body.quals) {
      expect(qual.label.length).toBeGreaterThan(0);
      expect(qual.description.length).toBeGreaterThan(0);
    }
  });

  test("GET /api/moore/options includes options.quals", async () => {
    const res = await fetch(`${running.url}/api/moore/options`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      options: {
        quals: Array<{ value: string; label: string; group?: string; source?: string }>;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.options.quals.map((choice) => choice.value)).toEqual([
      "objective-quality",
      "time-to-delivery",
      "cost",
    ]);
    expect(body.options.quals.map((choice) => choice.label)).toEqual([
      "Objective quality",
      "Time to delivery",
      "Cost",
    ]);
    for (const choice of body.options.quals) {
      expect(choice.group).toBe("qual");
      expect(choice.source).toBe("core-model");
    }
  });
});
