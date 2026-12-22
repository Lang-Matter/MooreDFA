import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWriteJson } from "../opencode/lib/store.ts";

const tempDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("atomicWriteJson cross-process safety", () => {
  test("retries transient EPERM/EBUSY renames and leaves no temp or lock files", () => {
    const dir = makeTmp("moore-store-");
    const target = path.join(dir, "state.json");
    const originalRename = fs.renameSync;
    const codes = ["EPERM", "EBUSY"];
    let calls = 0;
    try {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
        if (String(to) === target && calls < codes.length) {
          const code = codes[calls++]!;
          throw Object.assign(new Error(`${code}: simulated sharing violation`), { code });
        }
        return (originalRename as (from: fs.PathLike, to: fs.PathLike) => void)(from, to);
      }) as typeof fs.renameSync;
      atomicWriteJson(target, { ok: true, token: "a" });
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    }
    expect(calls).toBe(2);
    expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual({ ok: true, token: "a" });
    expect(fs.readdirSync(dir).filter((name) => name.endsWith(".tmp") || name.endsWith(".lock"))).toEqual([]);
  });

  test("keeps the previous target and cleans temp and lock when rename keeps failing", () => {
    const dir = makeTmp("moore-store-fail-");
    const target = path.join(dir, "state.json");
    atomicWriteJson(target, { version: 1 });
    const originalRename = fs.renameSync;
    try {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
        if (String(to) === target) {
          throw Object.assign(new Error("EBUSY: persistent sharing violation"), { code: "EBUSY" });
        }
        return (originalRename as (from: fs.PathLike, to: fs.PathLike) => void)(from, to);
      }) as typeof fs.renameSync;
      expect(() => atomicWriteJson(target, { version: 2 })).toThrow(/EBUSY/);
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    }
    expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual({ version: 1 });
    expect(fs.readdirSync(dir).filter((name) => name.endsWith(".tmp") || name.endsWith(".lock"))).toEqual([]);
  });

  test("cross-process workers leave valid JSON and zero temp or lock leftovers", async () => {
    const dir = makeTmp("moore-store-xproc-");
    const target = path.join(dir, "state.json");
    const worker = path.join(import.meta.dir, "helpers", "store-worker.ts");
    const runWorker = async (writer: string) => {
      const proc = Bun.spawn([process.execPath, worker, target, writer, "25"], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const stderr = await new Response(proc.stderr).text();
      const exitCode = await proc.exited;
      return { exitCode, stderr };
    };
    const results = await Promise.all([runWorker("worker-a"), runWorker("worker-b")]);
    for (const result of results) {
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
    }

    const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as { writer: string; seq: number };
    expect(["worker-a", "worker-b"]).toContain(parsed.writer);
    expect(Number.isInteger(parsed.seq)).toBe(true);
    expect(parsed.seq).toBeGreaterThanOrEqual(0);
    expect(parsed.seq).toBeLessThan(25);
    expect(fs.readdirSync(dir)).toEqual(["state.json"]);
  });
});
