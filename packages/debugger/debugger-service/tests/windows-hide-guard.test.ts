import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const GUARD = join(REPO_ROOT, "scripts", "ci", "check-windows-hide.mjs");
const FIXTURE_MARKER = "// windows-hide-guard: exempt-test-fixture\n";

async function runGuard(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, GUARD, ...args], {
    cwd: REPO_ROOT,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

function writeFixture(root: string, rel: string, content: string) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

describe("windowsHide CI guard (scripts/ci/check-windows-hide.mjs)", () => {
  test("passes on the real monorepo with non-zero spawn sites and exempt fixtures", async () => {
    const real = await runGuard(["--json"]);
    expect(real.exitCode, real.stderr).toBe(0);
    const realJson = JSON.parse(real.stdout) as {
      ok: boolean;
      violations: unknown[];
      spawnSites: number;
      exemptFixtures: number;
    };
    expect(realJson.ok).toBe(true);
    expect(realJson.violations).toEqual([]);
    expect(realJson.spawnSites).toBeGreaterThan(0);
    expect(realJson.exemptFixtures).toBeGreaterThan(0);
  }, 30_000);

  test("fails closed on synthetic unhidden spawn sites", async () => {
    const badRoot = mkdtempSync(join(tmpdir(), "i101-hide-bad-"));
    try {
      writeFixture(
        badRoot,
        "packages/good/src/ok.ts",
        "export const run = () => Bun.spawn(['echo'], { windowsHide: true });\n",
      );
      writeFixture(
        badRoot,
        "packages/good/src/not-child-process.ts",
        "export function spawn(task: () => void) { return task(); }\ntask.spawn(() => {});\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/bun-spawn.ts",
        "export const run = () => Bun.spawn(['echo'], { stdout: 'ignore' });\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/child-process.ts",
        "import { spawn } from 'node:child_process';\nexport const run = () => spawn('git', ['status'], { cwd: '.' });\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/namespace.ts",
        "import * as cp from 'node:child_process';\nexport const run = () => cp.execFileSync('git', ['status']);\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/alias-import.ts",
        "import { spawn as sp } from 'node:child_process';\nexport const run = () => sp('git', ['status']);\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/alias-require.ts",
        "const { execFile: run } = require('node:child_process');\nexport const go = () => run('git', ['status']);\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/namespace-newline.ts",
        "import * as cp from 'node:child_process';\nexport const run = () => cp.\nspawn('git', ['status']);\nexport const opt = () => cp?.spawn('git', ['status']);\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/chained-require.ts",
        "export const run = () => require('node:child_process').spawn('git', ['status']);\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/spread-override.ts",
        "import { spawn } from 'node:child_process';\nconst override = {};\nexport const run = () => spawn('git', ['status'], { windowsHide: true, ...override });\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/nested-options.ts",
        "import { spawn } from 'node:child_process';\nconst foo = (o: unknown) => o;\nexport const run = () => spawn(foo({ windowsHide: true }), ['status']);\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/bun-bracket.ts",
        "export const run = () => Bun['spawn'](['echo']);\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/dynamic-import.ts",
        "export async function run() { const cp = await import('node:child_process'); return cp.spawn('git', ['status']); }\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/get-builtin.ts",
        "const cp = process.getBuiltinModule('node:child_process');\nexport const run = () => cp.spawn('git', ['status']);\n",
      );
      writeFixture(
        badRoot,
        "packages/bad/src/regex-parens.ts",
        "import { spawn } from 'node:child_process';\nconst re = /[(]/g;\nexport const run = () => spawn('git', ['status'], { cwd: '.' });\n",
      );
      writeFixture(
        badRoot,
        "scripts/bad-start.ps1",
        "Start-Process -FilePath $desktopExe\n",
      );
      writeFixture(
        badRoot,
        "packages/fixture/tests/annotated.test.ts",
        `${FIXTURE_MARKER}export const run = () => Bun.spawn(['echo']);\n`,
      );
      writeFixture(
        badRoot,
        "packages/fixture/tests/unannotated.test.ts",
        "export const run = () => Bun.spawn(['echo']);\n",
      );
      const bad = await runGuard(["--root", badRoot, "--json"]);
      expect(bad.exitCode).toBe(1);
      const badJson = JSON.parse(bad.stdout) as {
        ok: boolean;
        exemptFixtures: number;
        violations: Array<{ file: string; caller: string }>;
      };
      expect(badJson.ok).toBe(false);
      expect(badJson.exemptFixtures).toBe(1);
      expect(badJson.violations.map((v) => v.file).sort()).toEqual([
        "packages/bad/src/alias-import.ts",
        "packages/bad/src/alias-require.ts",
        "packages/bad/src/bun-bracket.ts",
        "packages/bad/src/bun-spawn.ts",
        "packages/bad/src/chained-require.ts",
        "packages/bad/src/child-process.ts",
        "packages/bad/src/dynamic-import.ts",
        "packages/bad/src/get-builtin.ts",
        "packages/bad/src/namespace-newline.ts",
        "packages/bad/src/namespace.ts",
        "packages/bad/src/nested-options.ts",
        "packages/bad/src/regex-parens.ts",
        "packages/bad/src/spread-override.ts",
        "packages/fixture/tests/unannotated.test.ts",
        "scripts/bad-start.ps1",
      ]);
      expect(badJson.violations.find((v) => v.file.endsWith("child-process.ts"))?.caller).toBe("spawn");
      expect(badJson.violations.find((v) => v.file.endsWith("namespace.ts"))?.caller).toBe("cp.execFileSync");
    } finally {
      rmSync(badRoot, { recursive: true, force: true });
    }
  });

  test("passes on synthetic windowsHide-compliant spawn sites", async () => {
    const goodRoot = mkdtempSync(join(tmpdir(), "i101-hide-good-"));
    try {
      writeFixture(
        goodRoot,
        "packages/good/src/ok.ts",
        "export const run = () => Bun.spawn(['echo'], { windowsHide: true });\n",
      );
      writeFixture(
        goodRoot,
        "packages/good/src/child-process.ts",
        "import { spawn } from 'node:child_process';\nexport const run = () => spawn('git', ['status'], { windowsHide: true });\n",
      );
      writeFixture(
        goodRoot,
        "packages/fixture/tests/annotated.test.ts",
        `${FIXTURE_MARKER}export const run = () => Bun.spawn(['echo']);\n`,
      );
      writeFixture(
        goodRoot,
        "scripts/good-start.ps1",
        "Start-Process -FilePath $x -WindowStyle Hidden\n# windows-hide-guard: allow-interactive-launch (interactive GUI)\nStart-Process -FilePath $gui\n",
      );
      const good = await runGuard(["--root", goodRoot, "--json"]);
      expect(good.exitCode, good.stderr).toBe(0);
      const goodJson = JSON.parse(good.stdout) as { ok: boolean; spawnSites: number; exemptFixtures: number };
      expect(goodJson.ok).toBe(true);
      expect(goodJson.spawnSites).toBe(4);
      expect(goodJson.exemptFixtures).toBe(1);
    } finally {
      rmSync(goodRoot, { recursive: true, force: true });
    }
  });
});
