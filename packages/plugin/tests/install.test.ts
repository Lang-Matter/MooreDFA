// windows-hide-guard: exempt-test-fixture
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dir, "..");

describe("install-opencode script", () => {
  test("copies the plugin directory into a config dir without touching opencode.jsonc", () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-install-"));
    try {
      const res = spawnSync(process.execPath, [path.join(ROOT, "scripts", "install-opencode.ts"), "--config-dir", configDir], {
        encoding: "utf8",
        timeout: 20000,
      });
      expect(res.status).toBe(0);
      const out = JSON.parse(res.stdout);
      expect(out.ok).toBe(true);
      expect(out.configFileTouched).toBe(false);
      const dest = path.join(configDir, "plugins", "moore-automaton");
      expect(fs.existsSync(path.join(dest, "index.ts"))).toBe(true);
      expect(fs.existsSync(path.join(dest, "main.ts"))).toBe(true);
      expect(fs.existsSync(path.join(dest, "lib", "sidecar.ts"))).toBe(true);
      expect(fs.existsSync(path.join(dest, "install.json"))).toBe(true);
      expect(fs.existsSync(path.join(configDir, "opencode.jsonc"))).toBe(false);
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});
