import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertAllowedPath,
  assertSafeRelativePath,
  isAllowedPath,
  PathAllowlistError,
} from "../src/path-allowlist.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "installer-allowlist-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("installer-core path allowlist", () => {
  test("accepts paths inside allowed roots and rejects sibling prefix escapes", () => {
    const base = makeTempDir();
    const rootA = path.join(base, "root");
    const rootB = path.join(base, "root-evil");
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });

    expect(assertAllowedPath(path.join(rootA, "config", "opencode.jsonc"), [rootA])).toBe(
      path.join(rootA, "config", "opencode.jsonc"),
    );
    expect(assertAllowedPath("nested/file.txt", [rootA])).toBe(path.join(rootA, "nested", "file.txt"));
    expect(isAllowedPath(path.join(rootA, "a"), [rootA])).toBe(true);

    expect(() => assertAllowedPath(path.join(rootB, "secret.json"), [rootA])).toThrow(PathAllowlistError);
    expect(isAllowedPath(path.join(rootB, "secret.json"), [rootA])).toBe(false);
  });

  test("rejects parent traversal, absolute outside paths, NUL bytes, and empty allowlists", () => {
    const base = makeTempDir();
    const root = path.join(base, "root");
    fs.mkdirSync(root, { recursive: true });
    expect(() => assertAllowedPath(path.join(root, "..", "outside.txt"), [root])).toThrow(PathAllowlistError);
    expect(() => assertAllowedPath(path.join(base, "outside.txt"), [root])).toThrow(PathAllowlistError);
    expect(() => assertAllowedPath(`${root}/a\0b`, [root])).toThrow(PathAllowlistError);
    expect(() => assertAllowedPath(path.join(root, "x"), [])).toThrow(PathAllowlistError);
  });

  test("rejects symlink escapes out of an allowed root", () => {
    const base = makeTempDir();
    const root = path.join(base, "root");
    const outside = path.join(base, "outside");
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const link = path.join(root, "escape");
    try {
      fs.symlinkSync(outside, link, "dir");
    } catch {
      return;
    }
    expect(() => assertAllowedPath(path.join(link, "target.txt"), [root])).toThrow(PathAllowlistError);
  });

  test("validates relative paths for staging entries", () => {
    expect(assertSafeRelativePath("index.ts")).toBe("index.ts");
    expect(assertSafeRelativePath("./nested/file.json")).toBe("nested/file.json");
    expect(() => assertSafeRelativePath("../outside.txt")).toThrow(PathAllowlistError);
    expect(() => assertSafeRelativePath("/absolute.txt")).toThrow(PathAllowlistError);
    expect(() => assertSafeRelativePath("C:\\absolute.txt")).toThrow(PathAllowlistError);
    expect(() => assertSafeRelativePath("a/../../b")).toThrow(PathAllowlistError);
    expect(() => assertSafeRelativePath("")).toThrow(PathAllowlistError);
  });
});
