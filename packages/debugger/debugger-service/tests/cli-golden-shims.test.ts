import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommandBounded } from "../src/harness-prober.ts";

const HARNESSES = ["claude", "codex", "opencode", "gemini", "agy"] as const;

const GOLDEN: Record<string, { stdout: string; args: string[] }> = {
  claude: { stdout: '{"type":"system","subtype":"init","session_id":"golden-claude"}', args: ["--version"] },
  codex: { stdout: 'codex 0.42.0\n{"app-server":true}', args: ["app-server", "--print-startup-config"] },
  opencode: { stdout: 'opencode 1.2.3\nsqlite: ~/.local/share/opencode/opencode.db', args: ["--version"] },
  gemini: { stdout: '{"ok":true,"headless":true}', args: ["--headless", "--version"] },
  agy: { stdout: '{"ok":true,"headless":true}', args: ["--headless", "--version"] },
};

let shimDir = "";
const basePath = process.env.PATH || "";

function runShim(name: string, args: string[], scenario: string, timeoutMs: number) {
  return runCommandBounded([name, ...args], {
    timeoutMs,
    env: { ...process.env, PATH: `${shimDir}:${basePath}`, SHIM_SCENARIO: scenario },
  });
}

beforeAll(() => {
  shimDir = mkdtempSync(join(tmpdir(), "moore-cli-shims-"));
  for (const name of HARNESSES) {
    const body = `#!/usr/bin/env bash
case "\${SHIM_SCENARIO:-happy}" in
  happy) printf '%s\\n' '${GOLDEN[name]!.stdout}' ;;
  401) echo '401 Unauthorized: invalid api key' >&2; exit 1 ;;
  429) echo '429 Too Many Requests: retry later' >&2; exit 1 ;;
  truncated) printf '{"type":"stream_event","delta":' ;;
  malformed) printf '{not valid json' ;;
  hang) sleep 30 ;;
esac
`;
    const full = join(shimDir, name);
    writeFileSync(full, body, { encoding: "utf8", mode: 0o755 });
    writeFileSync(`${full}.cmd`, `@echo off\r\nif "%SHIM_SCENARIO%"=="401" exit /b 1\r\necho ${GOLDEN[name]!.stdout}\r\n`, "utf8");
  }
});

afterAll(() => {
  rmSync(shimDir, { recursive: true, force: true });
});

describe("hermetic golden CLI shims for paid harnesses", () => {
  test("happy path covers all 5 harnesses with zero API spend", async () => {
    for (const name of HARNESSES) {
      const run = await runShim(name, GOLDEN[name]!.args, "happy", 1500);
      expect(run.ok, name).toBe(true);
      expect(run.stdout).toContain(GOLDEN[name]!.stdout.split("\n")[0]!);
      expect(run.notFound).toBe(false);
    }
  });

  test("401 and 429 auth/rate-limit faults fail closed across all harnesses", async () => {
    for (const scenario of ["401", "429"] as const) {
      for (const name of HARNESSES) {
        const run = await runShim(name, ["--version"], scenario, 1500);
        expect(run.ok, `${name} ${scenario}`).toBe(false);
        expect(run.exitCode, `${name} ${scenario}`).toBe(1);
        expect(run.stderr).toContain(scenario === "401" ? "401 Unauthorized" : "429 Too Many Requests");
      }
    }
  });

  test("mid-stream truncation and malformed JSON are surfaced without hanging", async () => {
    for (const scenario of ["truncated", "malformed"] as const) {
      for (const name of HARNESSES) {
        const run = await runShim(name, ["--version"], scenario, 1500);
        expect(run.ok, `${name} ${scenario}`).toBe(true);
        expect(run.stdout).toContain(scenario === "truncated" ? '{"type":"stream_event"' : "{not valid json");
        let parsed = true;
        try { JSON.parse(run.stdout); } catch { parsed = false; }
        expect(parsed, `${name} ${scenario} should be invalid JSON`).toBe(false);
      }
    }
  });

  test("hung CLI processes are killed by the bounded timeout", async () => {
    for (const name of HARNESSES) {
      const started = performance.now();
      const run = await runShim(name, ["--version"], "hang", 150);
      expect(run.ok, name).toBe(false);
      expect(run.timedOut, name).toBe(true);
      expect(performance.now() - started, name).toBeLessThan(2500);
    }
  });

  test("Windows .cmd shim fixtures are emitted with CRLF quoting-safe payloads", async () => {
    const { readFileSync } = await import("node:fs");
    for (const name of HARNESSES) {
      const cmd = readFileSync(join(shimDir, `${name}.cmd`), "utf8");
      expect(cmd).toContain("\r\n");
      expect(cmd).toContain("@echo off");
      expect(cmd).toContain(GOLDEN[name]!.stdout.split("\n")[0]!);
    }
  });
});
