import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  GUI_BRIDGE_DIR_ENV,
  GUI_BRIDGE_FILENAME,
  GUI_BRIDGE_SCHEMA_VERSION,
  GUI_PLUGIN_ID,
  PANEL_DISCOVERY_FILENAME,
  PANEL_SERVICE_NAME,
  RUNE_DATA_DIR_ENV,
  parseGuiBridgeDiscovery,
  resolveGuiBridgeDirs,
  resolveRuneDataDir,
  writeGuiBridgeFile,
  writeGuiBridgeFiles,
  type GuiBridgeRecord,
} from "../src/rune-gui-bridge.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "gobp-rune-bridge-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

function sampleRecord(overrides: Partial<GuiBridgeRecord> = {}): GuiBridgeRecord {
  return {
    schemaVersion: GUI_BRIDGE_SCHEMA_VERSION,
    service: PANEL_SERVICE_NAME,
    host: "127.0.0.1",
    port: 41735,
    url: "http://127.0.0.1:41735",
    bootstrapUrl: "http://127.0.0.1:41735/?token=abc",
    token: "abc",
    pid: 4242,
    startedAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:01:00.000Z",
    ...overrides,
  };
}

describe("rune-gui-bridge", () => {
  test("parseGuiBridgeDiscovery accepts live panel.json, builds bootstrapUrl, rejects invalid records", () => {
    const updatedAt = "2026-12-21T01:00:00.000Z";
    const base = {
      schemaVersion: 1,
      service: PANEL_SERVICE_NAME,
      host: "127.0.0.1",
      port: 41735,
      url: "http://127.0.0.1:41735",
      bootstrapUrl: "http://127.0.0.1:41735/?token=tok",
      token: "tok",
      pid: 9,
      startedAt: "2026-12-21T00:00:00.000Z",
    };
    const parsed = parseGuiBridgeDiscovery(base, updatedAt);
    expect(parsed).toEqual({
      schemaVersion: 1,
      service: PANEL_SERVICE_NAME,
      host: "127.0.0.1",
      port: 41735,
      url: "http://127.0.0.1:41735",
      bootstrapUrl: "http://127.0.0.1:41735/?token=tok",
      token: "tok",
      pid: 9,
      startedAt: "2026-12-21T00:00:00.000Z",
      updatedAt,
    });
    // Missing bootstrapUrl is rebuilt from url + token.
    const rebuilt = parseGuiBridgeDiscovery({ ...base, bootstrapUrl: undefined }, updatedAt);
    expect(rebuilt?.bootstrapUrl).toBe("http://127.0.0.1:41735/?token=tok");

    expect(parseGuiBridgeDiscovery(null, updatedAt)).toBeNull();
    expect(parseGuiBridgeDiscovery({ ...base, service: "other" }, updatedAt)).toBeNull();
    expect(parseGuiBridgeDiscovery({ ...base, token: "" }, updatedAt)).toBeNull();
    expect(parseGuiBridgeDiscovery({ ...base, url: "http://example.com:41735" }, updatedAt)).toBeNull();
    expect(parseGuiBridgeDiscovery({ ...base, port: 0 }, updatedAt)).toBeNull();

    // Rejects https, file, credential-bearing, and mismatched-host URLs.
    expect(parseGuiBridgeDiscovery({ ...base, url: "https://127.0.0.1:41735" }, updatedAt)).toBeNull();
    expect(parseGuiBridgeDiscovery({ ...base, url: "file:///C:/x" }, updatedAt)).toBeNull();
    expect(parseGuiBridgeDiscovery({ ...base, url: "http://user:pw@127.0.0.1:41735" }, updatedAt)).toBeNull();
    expect(parseGuiBridgeDiscovery({ ...base, host: "evil.example" }, updatedAt)).toBeNull();
    expect(parseGuiBridgeDiscovery({ ...base, url: "http://127.0.0.1:41736" }, updatedAt)).toBeNull();

    // A bootstrapUrl whose origin differs (or has credentials/https) falls back to the constructed URL.
    const constructed = "http://127.0.0.1:41735/?token=tok";
    for (const bootstrapUrl of [
      "http://evil.example:41735/?token=tok",
      "https://127.0.0.1:41735/?token=tok",
      "http://user:pw@127.0.0.1:41735/?token=tok",
      "file:///C:/x",
    ]) {
      const sanitized = parseGuiBridgeDiscovery({ ...base, bootstrapUrl }, updatedAt);
      expect(sanitized).not.toBeNull();
      expect(sanitized?.bootstrapUrl).toBe(constructed);
    }

    // Valid loopback variants are accepted.
    expect(
      parseGuiBridgeDiscovery({ ...base, url: "http://localhost:41735", host: "localhost", bootstrapUrl: "" }, updatedAt)
        ?.bootstrapUrl,
    ).toBe("http://localhost:41735/?token=tok");
    expect(
      parseGuiBridgeDiscovery(
        { ...base, url: "http://[::1]:41735", host: "[::1]", bootstrapUrl: "" },
        updatedAt,
      )?.bootstrapUrl,
    ).toBe("http://[::1]:41735/?token=tok");
  });

  test("resolveGuiBridgeDirs honors explicit GOBP_RUNE_PLUGIN_DATA_DIR and skips auto-detect", () => {
    const a = path.join("C:\\tmp", "rune-a");
    const b = path.join("C:\\tmp", "rune-b");
    const env = { [GUI_BRIDGE_DIR_ENV]: `${a}${path.delimiter}${b}` } as NodeJS.ProcessEnv;
    const dirs = resolveGuiBridgeDirs({
      env,
      platform: "win32",
      home: "C:\\Users\\tester",
      existsSync: () => true,
    });
    expect(dirs).toEqual([path.resolve(a), path.resolve(b)]);
  });

  test("resolveGuiBridgeDirs auto-detects Windows channels where the Rune plugin is installed", () => {
    const appData = path.join("C:\\Users", "tester", "AppData", "Roaming");
    const stableRoot = path.join(appData, "rune-opencode.stable");
    const devRoot = path.join(appData, "rune-opencode");
    const pluginToml = path.join(stableRoot, "plugins", GUI_PLUGIN_ID, "plugin.toml");
    const dataDir = path.join(devRoot, "plugin-data", GUI_PLUGIN_ID);
    const env = { APPDATA: appData } as NodeJS.ProcessEnv;
    const dirs = resolveGuiBridgeDirs({
      env,
      platform: "win32",
      home: "C:\\Users\\tester",
      existsSync: (target) => target === pluginToml || target === dataDir,
    });
    expect(dirs).toEqual([
      path.join(stableRoot, "plugin-data", GUI_PLUGIN_ID),
      path.join(devRoot, "plugin-data", GUI_PLUGIN_ID),
    ]);
    // No installed plugin and no plugin-data dir means no bridge targets.
    expect(
      resolveGuiBridgeDirs({
        env,
        platform: "win32",
        home: "C:\\Users\\tester",
        existsSync: () => false,
      }),
    ).toEqual([]);
  });

  test("resolveGuiBridgeDirs discovers additional rune-opencode* channels from the base root", () => {
    const appData = path.join("C:\\Users", "tester", "AppData", "Roaming");
    const canaryRoot = path.join(appData, "rune-opencode.canary");
    const installed = path.join(canaryRoot, "plugins", GUI_PLUGIN_ID, "plugin.toml");
    const dirs = resolveGuiBridgeDirs({
      env: { APPDATA: appData } as NodeJS.ProcessEnv,
      platform: "win32",
      home: "C:\\Users\\tester",
      existsSync: (target) => target === installed,
      readdirSync: () => ["rune-opencode.canary", "rune-opencode.stable", "unrelated-dir"],
    });
    expect(dirs).toEqual([path.resolve(path.join(canaryRoot, "plugin-data", GUI_PLUGIN_ID))]);
  });

  test("GOBP_RUNE_PLUGIN_DATA_DIR disables auto-detect even when it contains no usable paths", () => {
    const env = {
      [GUI_BRIDGE_DIR_ENV]: ` ${path.delimiter} `,
      APPDATA: path.join("C:\\Users", "tester", "AppData", "Roaming"),
    } as NodeJS.ProcessEnv;
    const dirs = resolveGuiBridgeDirs({
      env,
      platform: "win32",
      home: "C:\\Users\\tester",
      existsSync: () => true,
      readdirSync: () => ["rune-opencode.stable"],
    });
    expect(dirs).toEqual([]);
  });

  test("resolveGuiBridgeDirs uses XDG data home on Linux when the plugin dir exists", () => {
    const xdg = path.join("/xdg", "data");
    const root = path.join(xdg, "rune-opencode");
    const installed = path.join(root, "plugins", GUI_PLUGIN_ID);
    const dirs = resolveGuiBridgeDirs({
      env: { XDG_DATA_HOME: xdg } as NodeJS.ProcessEnv,
      platform: "linux",
      home: "/home/tester",
      existsSync: (target) => target === installed,
    });
    expect(dirs).toEqual([path.resolve(path.join(root, "plugin-data", GUI_PLUGIN_ID))]);
  });

  test("resolveRuneDataDir honors explicit GOBP_RUNE_DATA_DIR then first existing channel", () => {
    const appData = path.join("C:\\Users", "tester", "AppData", "Roaming");
    const stableRoot = path.join(appData, "rune-opencode.stable");
    expect(
      resolveRuneDataDir({
        env: { APPDATA: appData, [RUNE_DATA_DIR_ENV]: "C:\\custom\\rune" } as NodeJS.ProcessEnv,
        platform: "win32",
        home: "C:\\Users\\tester",
        existsSync: () => false,
      }),
    ).toBe(path.resolve("C:\\custom\\rune"));
    expect(
      resolveRuneDataDir({
        env: { APPDATA: appData } as NodeJS.ProcessEnv,
        platform: "win32",
        home: "C:\\Users\\tester",
        existsSync: (target) => target === stableRoot,
      }),
    ).toBe(stableRoot);
    expect(
      resolveRuneDataDir({
        env: { APPDATA: appData } as NodeJS.ProcessEnv,
        platform: "win32",
        home: "C:\\Users\\tester",
        existsSync: () => false,
      }),
    ).toBeUndefined();
  });

  test("writeGuiBridgeFile writes valid JSON atomically and writeGuiBridgeFiles covers multiple dirs", () => {
    const dir = makeTempDir();
    const record = sampleRecord();
    const written = writeGuiBridgeFile(dir, record);
    expect(written).toBe(path.join(dir, GUI_BRIDGE_FILENAME));
    expect(fs.existsSync(written!)).toBe(true);
    expect(JSON.parse(fs.readFileSync(written!, "utf8"))).toEqual(record);
    expect(fs.readdirSync(dir).filter((name) => name.startsWith(".tmp-gui-bridge-"))).toEqual([]);

    const second = makeTempDir();
    const files = writeGuiBridgeFiles(record, [dir, second]);
    expect(files).toEqual([path.join(dir, GUI_BRIDGE_FILENAME), path.join(second, GUI_BRIDGE_FILENAME)]);
    expect(JSON.parse(fs.readFileSync(path.join(second, GUI_BRIDGE_FILENAME), "utf8")).token).toBe("abc");

    // A panel.json file name constant is exported for callers seeding from discovery.
    expect(PANEL_DISCOVERY_FILENAME).toBe("panel.json");
  });

  test("writeGuiBridgeFile replaces an existing bridge atomically without leaving temp files", () => {
    const dir = makeTempDir();
    const first = sampleRecord({ token: "first-token" });
    const second = sampleRecord({ token: "second-token", updatedAt: "2026-12-21T02:00:00.000Z" });
    const target = path.join(dir, GUI_BRIDGE_FILENAME);
    expect(writeGuiBridgeFile(dir, first)).toBe(target);
    expect(writeGuiBridgeFile(dir, second)).toBe(target);
    expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual(second);
    expect(fs.readdirSync(dir)).toEqual([GUI_BRIDGE_FILENAME]);
  });

  test("writeGuiBridgeFile retries rename and never leaves partial JSON when rename fails", () => {
    const dir = makeTempDir();
    const target = path.join(dir, GUI_BRIDGE_FILENAME);
    const first = sampleRecord({ token: "first-token" });
    const second = sampleRecord({ token: "second-token", updatedAt: "2026-12-21T02:00:00.000Z" });
    const originalRename = fs.renameSync;
    let renameCalls = 0;
    try {
      // Transient sharing violation: the first rename fails, the retry succeeds atomically.
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = ((...args: Parameters<typeof fs.renameSync>) => {
        renameCalls += 1;
        if (renameCalls === 1) {
          throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
        }
        return (originalRename as (...a: Parameters<typeof fs.renameSync>) => void)(...args);
      }) as typeof fs.renameSync;
      expect(writeGuiBridgeFile(dir, first)).toBe(target);
      expect(renameCalls).toBe(2);
      expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual(first);
      expect(fs.readdirSync(dir)).toEqual([GUI_BRIDGE_FILENAME]);

      // Persistent rename failure: keep the previous valid target untouched, clean the temp, return null.
      renameCalls = 0;
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = (() => {
        renameCalls += 1;
        throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      }) as unknown as typeof fs.renameSync;
      expect(writeGuiBridgeFile(dir, second)).toBeNull();
      expect(renameCalls).toBe(3);
      const raw = fs.readFileSync(target, "utf8");
      expect(() => JSON.parse(raw)).not.toThrow();
      expect(JSON.parse(raw)).toEqual(first);
      expect(fs.readdirSync(dir).filter((name) => name.startsWith(".tmp-gui-bridge-"))).toEqual([]);
      expect(fs.readdirSync(dir)).toEqual([GUI_BRIDGE_FILENAME]);
    } finally {
      (fs as unknown as { renameSync: typeof fs.renameSync }).renameSync = originalRename;
    }
  });
});
