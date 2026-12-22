import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../..");
const SCRIPT = join(ROOT, "scripts/verify-formal-docs.mjs");

function runVerifier(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, "--check", ...args], { cwd: ROOT, encoding: "utf8", windowsHide: true });
}

describe("formal docs verifier", () => {
  test("--check passes on the repository", () => {
    const result = runVerifier([]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("verify-formal-docs: OK");
  });

  test("exits 1 on stale claims and broken links in a negative fixture", () => {
    const fixture = mkdtempSync(join(tmpdir(), "formal-docs-"));
    try {
      cpSync(join(ROOT, "packages/core-model/src"), join(fixture, "packages/core-model/src"), { recursive: true });
      cpSync(join(ROOT, "docs"), join(fixture, "docs"), { recursive: true });
      cpSync(join(ROOT, "wiki"), join(fixture, "wiki"), { recursive: true });
      cpSync(join(ROOT, "README.md"), join(fixture, "README.md"));
      appendFileSync(join(fixture, "README.md"), "\nQuads drift\n\n[broken](missing-file.md)\n");
      const result = runVerifier(["--root", fixture]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("forbidden four-axis qual term");
      expect(result.stderr).toContain("broken link");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
