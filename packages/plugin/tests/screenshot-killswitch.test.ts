// windows-hide-guard: exempt-test-fixture
import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig } from "../opencode/lib/config.ts";
import { captureScreenshot, type CaptureFn } from "../opencode/lib/screenshots.ts";
import { createSidecarServer } from "../opencode/lib/sidecar.ts";

const ROOT = path.resolve(import.meta.dir, "..");
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);
const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) {
    try {
      cleanup.pop()!();
    } catch {}
  }
});

function sidecarConfig(dataDir: string, extra: Record<string, string> = {}) {
  return loadConfig({
    MOORE_DATA_DIR: dataDir,
    MOORE_SIDECAR_HOST: "127.0.0.1",
    MOORE_SIDECAR_PORT: "0",
    MOORE_BASE_URL: "http://127.0.0.1:1",
    MOORE_SIDECAR_AUTOSTART: "0",
    MOORE_WATCHDOG_POLL_MS: "0",
    ...extra,
  } as any);
}

describe("MOORE_SCREENSHOTS_DISABLED config", () => {
  test("defaults to disabled and requires explicit opt-in via asBool", () => {
    expect(loadConfig({} as any).screenshotsDisabled).toBe(true);
    expect(loadConfig({ MOORE_SCREENSHOTS_DISABLED: "0" } as any).screenshotsDisabled).toBe(false);
    expect(loadConfig({ MOORE_SCREENSHOTS_DISABLED: "false" } as any).screenshotsDisabled).toBe(false);
    expect(loadConfig({ MOORE_SCREENSHOTS_DISABLED: "1" } as any).screenshotsDisabled).toBe(true);
    expect(loadConfig({ MOORE_SCREENSHOTS_DISABLED: "true" } as any).screenshotsDisabled).toBe(true);
  });
});

describe("screenshot kill switch", () => {
  test("captureScreenshot throws before creating directories or spawning when disabled", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-killswitch-"));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const outPath = path.join(dir, "new-dir", "shot.png");
    const config = sidecarConfig(dir, { MOORE_SCREENSHOTS_DISABLED: "1", MOORE_DESKTOP_FALLBACK: "1" });

    await expect(captureScreenshot({ mode: "moore", url: "http://127.0.0.1:4129/", outPath, config })).rejects.toThrow(
      "screenshot capture disabled (MOORE_SCREENSHOTS_DISABLED)",
    );
    expect(fs.existsSync(path.dirname(outPath))).toBe(false);
    expect(fs.existsSync(outPath)).toBe(false);
  });

  test("desktop capture modes are rejected fail-closed and removed env knobs cannot enable them", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-killswitch-"));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const outPath = path.join(dir, "desktop.png");
    const config = sidecarConfig(dir, {
      MOORE_SCREENSHOTS_DISABLED: "0",
      MOORE_DESKTOP_FALLBACK: "1",
    });
    expect((config as Record<string, unknown>).desktopFallback).toBeUndefined();
    await expect(
      captureScreenshot({ mode: "desktop", url: "http://127.0.0.1:4129/", outPath, config }),
    ).rejects.toThrow("desktop screenshot capture is not permitted");
    expect(fs.existsSync(outPath)).toBe(false);
  });
});

describe("sidecar kill switch", () => {
  function fakeMoore() {
    return {
      baseUrl: "http://127.0.0.1:1",
      async dispatch(verb: string) {
        return { ok: true, verb, automaton: { automatonId: "aut-test", name: "n", currentState: "ACTIVE", stepCount: 1 } };
      },
      async listAutomatons() {
        return { ok: true, automatons: [] };
      },
      async manifest() {
        return { ok: true };
      },
    } as any;
  }

  function fakePublisher() {
    return {
      async publish() {
        return { repo: "test/repo", branch: "main", commit: "abc123", pushed: false, relativeFile: "sessions/test.png" };
      },
    } as any;
  }

  test("/api/capture returns 403, events log capture-blocked, health/status report the switch", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-sidecar-killswitch-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const config = sidecarConfig(dataDir, { MOORE_SCREENSHOTS_DISABLED: "1" });
    let captureCalls = 0;
    const capture: CaptureFn = async () => {
      captureCalls++;
      throw new Error("capture must not be called when disabled");
    };
    const handle = createSidecarServer(config, { moore: fakeMoore(), capture, publisher: fakePublisher() });
    cleanup.push(() => handle.stop());

    const health = (await fetch(`${handle.url}/health`).then((r) => r.json())) as any;
    expect(health.screenshotsDisabled).toBe(true);
    const status = (await fetch(`${handle.url}/api/status`).then((r) => r.json())) as any;
    expect(status.screenshotsDisabled).toBe(true);

    const capRes = await fetch(`${handle.url}/api/capture`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:1" },
      body: JSON.stringify({ sessionID: "ses_disabled", reason: "test", mode: "desktop" }),
    });
    expect(capRes.status).toBe(403);
    expect(await capRes.json()).toEqual({ ok: false, error: "screenshots disabled" });

    const result = await handle.processEvent({
      type: "prompt",
      sessionID: "ses_disabled",
      eventId: "evt-disabled",
      text: "hello",
    } as any);
    expect(result.ok).toBe(false);
    expect(result.captureError).toContain("MOORE_SCREENSHOTS_DISABLED");
    expect(captureCalls).toBe(0);

    const log = fs
      .readFileSync(path.join(dataDir, "events.ndjson"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(log.some((entry) => entry.kind === "capture-blocked")).toBe(true);
    expect(log.some((entry) => entry.kind === "capture-failed")).toBe(false);
  });

  test("when unset, /api/capture captures normally and reports screenshotsDisabled false", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-sidecar-enabled-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const config = sidecarConfig(dataDir, { MOORE_SCREENSHOTS_DISABLED: "0" });
    let captureCalls = 0;
    const capture: CaptureFn = async ({ outPath }) => {
      captureCalls++;
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, ONE_PIXEL_PNG);
      return { method: "test-capture", targetUrl: "http://test/moore", bytes: ONE_PIXEL_PNG.length, extraFiles: [] };
    };
    const handle = createSidecarServer(config, { moore: fakeMoore(), capture, publisher: fakePublisher() });
    cleanup.push(() => handle.stop());

    const health = (await fetch(`${handle.url}/health`).then((r) => r.json())) as any;
    expect(health.screenshotsDisabled).toBe(false);
    const status = (await fetch(`${handle.url}/api/status`).then((r) => r.json())) as any;
    expect(status.screenshotsDisabled).toBe(false);

    const capRes = await fetch(`${handle.url}/api/capture`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:1" },
      body: JSON.stringify({ sessionID: "ses_enabled", reason: "test", mode: "moore" }),
    });
    expect(capRes.status).toBe(200);
    const body = (await capRes.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.screenshot?.method).toBe("test-capture");
    expect(captureCalls).toBe(1);
  });
});

describe("install-opencode kill switch", () => {
  function runInstall(configDir: string, args: string[], envValue?: string) {
    const env = { ...process.env };
    if (envValue === undefined) delete env.MOORE_SCREENSHOTS_DISABLED;
    else env.MOORE_SCREENSHOTS_DISABLED = envValue;
    return spawnSync(process.execPath, [path.join(ROOT, "scripts", "install-opencode.ts"), "--config-dir", configDir, ...args], {
      encoding: "utf8",
      timeout: 20000,
      env,
    });
  }

  test("with the switch set it prints a notice, preserves modified files without --force, and overwrites with --force", () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-install-killswitch-"));
    cleanup.push(() => fs.rmSync(configDir, { recursive: true, force: true }));
    const dest = path.join(configDir, "plugins", "moore-automaton");

    const first = runInstall(configDir, [], "1");
    expect(first.status).toBe(0);
    expect(first.stderr).toContain("MOORE_SCREENSHOTS_DISABLED");
    expect(JSON.parse(first.stdout).screenshotsDisabled).toBe(true);

    const modified = "// locally modified installed file\n";
    fs.writeFileSync(path.join(dest, "README.md"), modified, "utf8");
    const second = runInstall(configDir, [], "1");
    expect(second.status).toBe(0);
    expect(second.stderr).toContain("MOORE_SCREENSHOTS_DISABLED");
    const secondOut = JSON.parse(second.stdout);
    expect(secondOut.ok).toBe(true);
    expect(secondOut.skippedModified).toContain("README.md");
    expect(fs.readFileSync(path.join(dest, "README.md"), "utf8")).toBe(modified);

    const forced = runInstall(configDir, ["--force"], "1");
    expect(forced.status).toBe(0);
    expect(JSON.parse(forced.stdout).skippedModified).toEqual([]);
    expect(fs.readFileSync(path.join(dest, "README.md"), "utf8")).toBe(
      fs.readFileSync(path.join(ROOT, "opencode", "README.md"), "utf8"),
    );
  });

  test("repeated protected runs keep preserving a modified file until --force overwrites it", () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-install-killswitch-repeat-"));
    cleanup.push(() => fs.rmSync(configDir, { recursive: true, force: true }));
    const dest = path.join(configDir, "plugins", "moore-automaton");

    const first = runInstall(configDir, [], "1");
    expect(first.status).toBe(0);

    const modified = "// locally modified installed file\n";
    fs.writeFileSync(path.join(dest, "README.md"), modified, "utf8");

    for (let run = 0; run < 2; run++) {
      const res = runInstall(configDir, [], "1");
      expect(res.status).toBe(0);
      expect(res.stderr).toContain("MOORE_SCREENSHOTS_DISABLED");
      const out = JSON.parse(res.stdout);
      expect(out.ok).toBe(true);
      expect(out.skippedModified).toContain("README.md");
      expect(fs.readFileSync(path.join(dest, "README.md"), "utf8")).toBe(modified);
    }

    const forced = runInstall(configDir, ["--force"], "1");
    expect(forced.status).toBe(0);
    expect(JSON.parse(forced.stdout).skippedModified).toEqual([]);
    expect(fs.readFileSync(path.join(dest, "README.md"), "utf8")).toBe(
      fs.readFileSync(path.join(ROOT, "opencode", "README.md"), "utf8"),
    );
  });

  test("when unset it overwrites installed files normally without a kill-switch notice", () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-install-enabled-"));
    cleanup.push(() => fs.rmSync(configDir, { recursive: true, force: true }));
    const dest = path.join(configDir, "plugins", "moore-automaton");

    const first = runInstall(configDir, []);
    expect(first.status).toBe(0);
    expect(first.stderr).not.toContain("MOORE_SCREENSHOTS_DISABLED");
    const modified = "// locally modified installed file\n";
    fs.writeFileSync(path.join(dest, "README.md"), modified, "utf8");

    const second = runInstall(configDir, []);
    expect(second.status).toBe(0);
    expect(JSON.parse(second.stdout).skippedModified).toEqual([]);
    expect(fs.readFileSync(path.join(dest, "README.md"), "utf8")).toBe(
      fs.readFileSync(path.join(ROOT, "opencode", "README.md"), "utf8"),
    );
  });
});
