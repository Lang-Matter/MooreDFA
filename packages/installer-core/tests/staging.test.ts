import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PathAllowlistError } from "../src/path-allowlist.ts";
import { atomicStageDirectory } from "../src/staging.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "installer-stage-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("installer-core atomic sibling staging", () => {
  test("stages beside the target and atomically swaps files", () => {
    const parent = makeTempDir();
    const target = path.join(parent, "plugins", "demo");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "old.txt"), "old");

    const result = atomicStageDirectory({
      targetDir: target,
      files: [
        { relativePath: "index.ts", content: "export const value = 1;\n" },
        { relativePath: "nested/data.json", content: "{\"ok\":true}\n" },
      ],
      now: () => 1234567890,
    });

    expect(result.swapped).toBe(true);
    expect(result.filesWritten).toBe(2);
    expect(fs.readFileSync(path.join(target, "index.ts"), "utf8")).toBe("export const value = 1;\n");
    expect(fs.readFileSync(path.join(target, "nested", "data.json"), "utf8")).toBe("{\"ok\":true}\n");
    expect(fs.existsSync(path.join(target, "old.txt"))).toBe(false);
    const siblings = fs.readdirSync(path.dirname(target));
    expect(siblings).toEqual(["demo"]);
  });

  test("rolls back to the original target on simulated EBUSY during swap", () => {
    const parent = makeTempDir();
    const target = path.join(parent, "demo");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "old.txt"), "keep-me");

    const busy = Object.assign(new Error("simulated EBUSY on swap"), { code: "EBUSY" });
    expect(() =>
      atomicStageDirectory({
        targetDir: target,
        files: [{ relativePath: "new.txt", content: "new" }],
        renameSync: () => {
          throw busy;
        },
        now: () => 42,
      }),
    ).toThrow(/EBUSY/);

    expect(fs.readFileSync(path.join(target, "old.txt"), "utf8")).toBe("keep-me");
    expect(fs.existsSync(path.join(target, "new.txt"))).toBe(false);
    expect(fs.readdirSync(parent)).toEqual(["demo"]);
  });

  test("can keep the previous target as a sibling backup", () => {
    const parent = makeTempDir();
    const target = path.join(parent, "demo");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "v1.txt"), "v1");

    const result = atomicStageDirectory({
      targetDir: target,
      files: [{ relativePath: "v2.txt", content: "v2" }],
      keepBackup: true,
    });
    expect(result.backupDir).toBeDefined();
    expect(fs.readFileSync(path.join(result.backupDir!, "v1.txt"), "utf8")).toBe("v1");
    expect(fs.existsSync(path.join(target, "v2.txt"))).toBe(true);
  });

  test("rejects staging inside the target and path traversal entries", () => {
    const parent = makeTempDir();
    const target = path.join(parent, "demo");
    fs.mkdirSync(target, { recursive: true });
    expect(() =>
      atomicStageDirectory({
        targetDir: target,
        stageParentDir: path.join(target, "stage"),
        files: [{ relativePath: "x.txt", content: "x" }],
      }),
    ).toThrow(PathAllowlistError);
    expect(() =>
      atomicStageDirectory({
        targetDir: target,
        files: [{ relativePath: "../escape.txt", content: "x" }],
      }),
    ).toThrow(PathAllowlistError);
    expect(fs.existsSync(path.join(parent, "escape.txt"))).toBe(false);
  });
});
