import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const DEMO_TARGETS = [".claude", ".codex", ".gemini", join(".config", "opencode"), ".moore"];

function sha256Tree(targetPath: string): string {
  const hash = createHash("sha256");
  if (!existsSync(targetPath)) {
    hash.update("MISSING");
    return hash.digest("hex");
  }
  const walk = (current: string) => {
    const stat = lstatSync(current);
    const rel = relative(targetPath, current).replace(/\\/g, "/");
    if (stat.isSymbolicLink()) {
      hash.update(`L:${rel}:${readlinkSync(current)}\n`);
      return;
    }
    if (stat.isDirectory()) {
      hash.update(`D:${rel}\n`);
      for (const name of readdirSync(current).sort()) walk(join(current, name));
      return;
    }
    if (stat.isFile()) {
      hash.update(`F:${rel}:${stat.size}\n`);
      hash.update(readFileSync(current));
    }
  };
  walk(targetPath);
  return hash.digest("hex");
}

function hashHomeConfigs(): Record<string, string> {
  const home = homedir();
  return Object.fromEntries(DEMO_TARGETS.map((target) => [target, sha256Tree(join(home, target))]));
}

async function readUntil(stream: ReadableStream<Uint8Array>, pattern: RegExp, timeoutMs: number): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolveRead) => {
          timer = setTimeout(
            () => resolveRead({ done: true, value: undefined }),
            Math.max(1, deadline - Date.now()),
          );
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (chunk.value) buffer += decoder.decode(chunk.value, { stream: true });
      if (pattern.test(buffer)) return buffer;
      if (chunk.done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return buffer;
}

describe("sandboxed demo (scripts/demo.mjs)", () => {
  test("bun run demo -- --smoke boots ephemeral Hollow Shell with C4 tree and wipes sandbox without touching home configs", async () => {
    const before = hashHomeConfigs();
    const childTmp = mkdtempSync(join(tmpdir(), "i101-demo-smoke-"));
    try {
      const proc = Bun.spawn([process.execPath, "run", "demo", "--", "--smoke"], {
        cwd: REPO_ROOT,
        env: { ...process.env, TMPDIR: childTmp, TEMP: childTmp, TMP: childTmp },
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
      expect(exitCode, `${stdout}\n${stderr}`).toBe(0);
      const urlMatch = /http:\/\/127\.0\.0\.1:(\d+)\/\?panels=2/.exec(stdout);
      expect(urlMatch).toBeTruthy();
      expect(stdout).toContain("smoke OK");
      const sandboxMatch = /temp sandbox:\s*(\S+)/.exec(stdout);
      expect(sandboxMatch).toBeTruthy();
      expect(existsSync(sandboxMatch![1]!)).toBe(false);
      expect(readdirSync(childTmp).filter((name) => name.startsWith("moore-demo-"))).toEqual([]);
    } finally {
      rmSync(childTmp, { recursive: true, force: true });
    }
    expect(hashHomeConfigs()).toEqual(before);
  }, 60_000);

  test("SIGTERM wipes the temp sandbox and leaves home configs untouched", async () => {
    if (process.platform === "win32") return;
    const before = hashHomeConfigs();
    const childTmp = mkdtempSync(join(tmpdir(), "i101-demo-sig-"));
    let proc: ReturnType<typeof Bun.spawn> | null = null;
    try {
      proc = Bun.spawn([process.execPath, "scripts/demo.mjs"], {
        cwd: REPO_ROOT,
        env: { ...process.env, TMPDIR: childTmp, TEMP: childTmp, TMP: childTmp },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const output = await readUntil(proc.stdout as ReadableStream<Uint8Array>, /temp sandbox:\s*\S+/, 15_000);
      const sandboxMatch = /temp sandbox:\s*(\S+)/.exec(output);
      expect(sandboxMatch, output).toBeTruthy();
      const sandboxPath = sandboxMatch![1]!;
      expect(existsSync(sandboxPath)).toBe(true);
      proc.kill("SIGTERM");
      await proc.exited;
      expect(existsSync(sandboxPath)).toBe(false);
      expect(readdirSync(childTmp).filter((name) => name.startsWith("moore-demo-"))).toEqual([]);
    } finally {
      if (proc) {
        try {
          proc.kill("SIGKILL");
        } catch {}
        await proc.exited.catch(() => {});
      }
      rmSync(childTmp, { recursive: true, force: true });
    }
    expect(hashHomeConfigs()).toEqual(before);
  }, 60_000);
});
