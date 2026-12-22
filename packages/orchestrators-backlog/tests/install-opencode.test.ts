import { afterEach, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildServerConfig,
  getDefaultConfigDir,
  getDefaultDataDir,
  getDefaultOpencodeDbPath,
  installOpenCode,
  parseInstallerArgs,
  parsePatchedConfig,
  resolveBunPath,
  uninstallOpenCode,
  type InstallOptions,
} from "../scripts/install-opencode.ts";
import { deleteJsoncProperty, parseJsoncValue, setJsoncValue } from "../scripts/lib/jsonc-patch.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const tempDirs: string[] = [];
const FIXED_DATE = new Date("2026-12-19T12:34:56.789Z");

function makeTempDir(prefix = "gobp-oc-install-"): string {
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

function makeOptions(base: string, overrides: Partial<InstallOptions> = {}): InstallOptions {
  return {
    configDir: path.join(base, "config dir A & B"),
    dataDir: path.join(base, "data dir with spaces"),
    opencodeDb: path.join(base, "db dir", "opencode.db"),
    bun: "C:\\Program Files\\Bun\\bun.exe",
    sourceDir: REPO_ROOT,
    dryRun: false,
    uninstall: false,
    runeDataDir: path.join(base, "rune data dir"),
    now: () => FIXED_DATE,
    ...overrides,
  };
}

function listBackups(configDir: string, configName: string): string[] {
  if (!fs.existsSync(configDir)) return [];
  return fs
    .readdirSync(configDir)
    .filter((name) => name.startsWith(`${configName}.gobp-backup-`))
    .sort();
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(root)) return out;
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else out.push(path.relative(root, full).split(path.sep).join("/"));
    }
  };
  visit(root);
  return out.sort();
}

describe("install-opencode", () => {
  test("fresh install creates opencode.jsonc, canonical mcp.servers.gobp, runtime plugin (exact contents), skills, and commands", () => {
    const base = makeTempDir();
    const opts = makeOptions(base);
    const result = installOpenCode(opts);

    expect(result.ok).toBe(true);
    expect(result.configFile).toBe(path.join(opts.configDir, "opencode.jsonc"));
    expect(result.configChanged).toBe(true);
    expect(result.configBackupPath).toBeUndefined(); // no pre-existing config to back up
    expect(result.pluginInstalled).toBe(true);
    expect([...result.skills].sort()).toEqual([
      "gobp-backlog",
      "gobp-reply-agent",
      "gobp-review-policy",
      "gobp-stall-recovery",
      "gobp-target-route",
    ]);
    expect([...result.commands].sort()).toEqual([
      "gobp-backlog.md",
      "gobp-orchestration.md",
      "gobp-reply-agent.md",
      "gobp-review-policy.md",
      "gobp-stall-recovery.md",
    ]);

    const configText = fs.readFileSync(result.configFile, "utf8");
    const cfg = parsePatchedConfig(configText) as any;
    expect(cfg.experimental.mcp_apps).toBe(true);
    const server = cfg.mcp.servers.gobp;
    const pluginDir = path.join(opts.configDir, "plugins", "orchestrator-backlog");
    expect(server.type).toBe("local");
    expect(server.command).toEqual([
      opts.bun,
      path.join(pluginDir, "dist", "server.mjs"),
      `--data_dir=${opts.dataDir}`,
      `--opencode_db=${opts.opencodeDb}`,
      "--surface=opencode",
    ]);
    expect(server.environment).toEqual({ DO_NOT_TRACK: "1" });
    expect(server.disabled).toBe(false);
    expect(server.codemode).toBe(false);
    expect(server.protocol).toBe("legacy");
    expect(cfg.plugins).toBeUndefined(); // auto-discovered plugin directory, no config entry needed
    expect(cfg.mcp.serena).toBeUndefined();

    // Runtime plugin directory contains exactly the expected runtime files (no node_modules/src/tests/ui/etc.).
    const runtimeFiles = walkFiles(pluginDir);
    expect(runtimeFiles).toContain("index.ts");
    expect(runtimeFiles).toContain("dist/server.mjs");
    expect(runtimeFiles).toContain("dist/panel.html");
    expect(runtimeFiles).toContain("dist/app.html");
    expect(runtimeFiles).toContain("plugin.json");
    expect(runtimeFiles).toContain("package.json");
    expect(runtimeFiles).toContain("README.md");
    expect(runtimeFiles).toContain("mcp_config.json");
    expect(runtimeFiles).toContain("rules/AGENTS.md");
    expect(runtimeFiles).toContain("skills/gobp-backlog/SKILL.md");
    expect(runtimeFiles).toContain("commands/gobp-backlog.md");
    expect(runtimeFiles).toContain(".gobp-install.json");
    for (const forbidden of [
      "node_modules/",
      "src/",
      "tests/",
      "ui/",
      "scripts/",
      "verification/",
      ".git/",
    ]) {
      expect(runtimeFiles.some((f) => f === forbidden.slice(0, -1) || f.startsWith(forbidden))).toBe(false);
    }
    expect(runtimeFiles.every((f) => !f.endsWith(".log") && !f.endsWith(".ts") || f === "index.ts")).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, ".gobp-install.json"), "utf8"));
    expect(manifest.pluginId).toBe("orchestrator-backlog");
    expect(manifest.configFile).toBe(result.configFile);
    expect(manifest.managedSkills.length).toBe(5);
    expect(manifest.managedCommands.length).toBe(5);

    // Skills + commands installed into the OpenCode config dirs with managed markers.
    for (const skill of result.skills) {
      const skillDir = path.join(opts.configDir, "skills", skill);
      expect(fs.existsSync(path.join(skillDir, "SKILL.md"))).toBe(true);
      expect(fs.existsSync(path.join(skillDir, ".gobp-managed"))).toBe(true);
      const content = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
      expect(content).toContain(`name: ${skill}`);
      expect(content).toContain("gobp_");
    }
    for (const command of result.commands) {
      expect(fs.existsSync(path.join(opts.configDir, "commands", command))).toBe(true);
    }
    // No leftover staging directories.
    const pluginsDir = path.join(opts.configDir, "plugins");
    expect(fs.readdirSync(pluginsDir)).toEqual(["orchestrator-backlog"]);
  });

  test("existing JSONC config: preserves comments, legacy mcp.serena, plugin/plugins, agents, and unrelated experimental keys; backup created once; idempotent", () => {
    const base = makeTempDir();
    const opts = makeOptions(base);
    fs.mkdirSync(opts.configDir, { recursive: true });
    const configPath = path.join(opts.configDir, "opencode.jsonc");
    const original = `{
  // user header comment
  "$schema": "https://opencode.ai/config.json",
  "plugin": [
    "./plugins/oma/oma.ts" // legacy plugin key
  ],
  "mcp": {
    // keep serena legacy entry
    "serena": {
      "type": "local",
      "command": ["oma", "bridge", "--context", "oma"],
      "enabled": true
    }
  },
  "experimental": {
    "mcp_apps": true,
    "sidebar_multi_select": true // unrelated experimental flag
  },
  "agents": {
    "title": {
      "model": "openrouter/deepseek/deepseek-v4.1-flash-1214:tee#low"
    }
  },
  "custom_key": { "keep": [1, 2, 3] }
}
`;
    fs.writeFileSync(configPath, original, "utf8");

    // Unrelated skills/commands must be preserved.
    fs.mkdirSync(path.join(opts.configDir, "skills", "unrelated-skill"), { recursive: true });
    fs.writeFileSync(path.join(opts.configDir, "skills", "unrelated-skill", "SKILL.md"), "---\nname: unrelated-skill\n---\n", "utf8");
    fs.mkdirSync(path.join(opts.configDir, "commands"), { recursive: true });
    fs.writeFileSync(path.join(opts.configDir, "commands", "review.md"), "---\ndescription: unrelated\n---\nBody\n", "utf8");

    const first = installOpenCode(opts);
    expect(first.configChanged).toBe(true);
    expect(first.configBackupPath).toBeDefined();
    const textAfterFirst = fs.readFileSync(configPath, "utf8");
    expect(textAfterFirst).toContain("// user header comment");
    expect(textAfterFirst).toContain("// legacy plugin key");
    expect(textAfterFirst).toContain("// keep serena legacy entry");
    expect(textAfterFirst).toContain("// unrelated experimental flag");

    const cfg = parseJsoncValue(textAfterFirst) as any;
    expect(cfg.$schema).toBe("https://opencode.ai/config.json");
    expect(cfg.plugin).toEqual(["./plugins/oma/oma.ts"]);
    expect(cfg.mcp.serena).toEqual({ type: "local", command: ["oma", "bridge", "--context", "oma"], enabled: true });
    expect(cfg.mcp.servers.gobp.type).toBe("local");
    expect(cfg.experimental.mcp_apps).toBe(true);
    expect(cfg.experimental.sidebar_multi_select).toBe(true);
    expect(cfg.agents.title.model).toBe("openrouter/deepseek/deepseek-v4.1-flash-1214:tee#low");
    expect(cfg.custom_key).toEqual({ keep: [1, 2, 3] });

    // Backup is a byte-for-byte copy of the original and only one backup exists after repeat installs.
    const backups = listBackups(opts.configDir, "opencode.jsonc");
    expect(backups.length).toBe(1);
    expect(fs.readFileSync(path.join(opts.configDir, backups[0]!), "utf8")).toBe(original);

    expect(fs.existsSync(path.join(opts.configDir, "skills", "unrelated-skill", "SKILL.md"))).toBe(true);
    expect(fs.readFileSync(path.join(opts.configDir, "commands", "review.md"), "utf8")).toContain("unrelated");

    const second = installOpenCode({ ...opts, now: () => new Date("2026-12-19T13:00:00.000Z") });
    expect(second.configChanged).toBe(false);
    expect(fs.readFileSync(configPath, "utf8")).toBe(textAfterFirst);
    expect(listBackups(opts.configDir, "opencode.jsonc").length).toBe(1);
    expect(fs.existsSync(path.join(opts.configDir, "plugins", "orchestrator-backlog", "index.ts"))).toBe(true);
  });

  test("existing opencode.json (no comments) is patched in place; legacy direct mcp.gobp is migrated; both files => jsonc preferred", () => {
    const base = makeTempDir();
    const opts = makeOptions(base, { configDir: path.join(base, "json-config") });
    fs.mkdirSync(opts.configDir, { recursive: true });
    const jsonPath = path.join(opts.configDir, "opencode.json");
    const original = JSON.stringify(
      {
        mcp: {
          serena: { type: "local", command: ["oma", "bridge"], enabled: true },
          gobp: { type: "local", command: ["old-bun", "/old/server.mjs"], enabled: true },
        },
        agents: { title: { model: "openrouter/model" } },
      },
      null,
      2,
    );
    fs.writeFileSync(jsonPath, original, "utf8");

    const result = installOpenCode(opts);
    expect(result.configFile).toBe(jsonPath);
    expect(fs.existsSync(path.join(opts.configDir, "opencode.jsonc"))).toBe(false);
    const cfg = parseJsoncValue(fs.readFileSync(jsonPath, "utf8")) as any;
    expect(cfg.mcp.gobp).toBeUndefined(); // legacy direct entry removed
    expect(cfg.mcp.serena).toEqual({ type: "local", command: ["oma", "bridge"], enabled: true });
    expect(cfg.mcp.servers.gobp.type).toBe("local");
    expect(cfg.mcp.servers.gobp.command[0]).toBe(opts.bun);
    expect(cfg.agents.title.model).toBe("openrouter/model");
    const backups = listBackups(opts.configDir, "opencode.json");
    expect(backups.length).toBe(1);
    expect(fs.readFileSync(path.join(opts.configDir, backups[0]!), "utf8")).toBe(original);

    // When both files exist, the installer edits opencode.jsonc (OpenCode's Config.update target).
    const bothDir = path.join(base, "both-config");
    fs.mkdirSync(bothDir, { recursive: true });
    fs.writeFileSync(path.join(bothDir, "opencode.json"), '{ "agents": { "a": { "model": "x" } } }\n', "utf8");
    fs.writeFileSync(path.join(bothDir, "opencode.jsonc"), '{\n  // jsonc wins\n  "agents": { "a": { "model": "y" } }\n}\n', "utf8");
    const bothOpts = makeOptions(base, { configDir: bothDir });
    const bothResult = installOpenCode(bothOpts);
    expect(bothResult.configFile).toBe(path.join(bothDir, "opencode.jsonc"));
    expect(fs.readFileSync(path.join(bothDir, "opencode.json"), "utf8")).toContain('"model": "x"');
    const bothCfg = parseJsoncValue(fs.readFileSync(path.join(bothDir, "opencode.jsonc"), "utf8")) as any;
    expect(bothCfg.mcp.servers.gobp.type).toBe("local");
    expect(bothCfg.agents.a.model).toBe("y");
  });

  test("dry-run writes nothing (fresh and existing config)", () => {
    const base = makeTempDir();
    const freshDir = path.join(base, "fresh-config-dir");
    const freshOpts = makeOptions(base, { configDir: freshDir, dryRun: true });
    const fresh = installOpenCode(freshOpts);
    expect(fresh.dryRun).toBe(true);
    expect(fresh.configChanged).toBe(true);
    expect(fresh.pluginInstalled).toBe(false);
    expect(fresh.skills.length).toBe(5);
    expect(fresh.commands.length).toBe(5);
    expect(fs.existsSync(freshDir)).toBe(false);

    const existingDir = path.join(base, "existing-config-dir");
    fs.mkdirSync(existingDir, { recursive: true });
    const configPath = path.join(existingDir, "opencode.jsonc");
    const original = '{\n  // stay\n  "experimental": { "mcp_apps": false }\n}\n';
    fs.writeFileSync(configPath, original, "utf8");
    const dry = installOpenCode(makeOptions(base, { configDir: existingDir, dryRun: true }));
    expect(dry.configChanged).toBe(true);
    expect(fs.readFileSync(configPath, "utf8")).toBe(original);
    expect(listBackups(existingDir, "opencode.jsonc")).toEqual([]);
    expect(fs.existsSync(path.join(existingDir, "plugins"))).toBe(false);
    expect(fs.existsSync(path.join(existingDir, "skills"))).toBe(false);
    expect(fs.existsSync(path.join(existingDir, "commands"))).toBe(false);
  });

  test("paths with spaces and '&' survive config registration and subprocess-free file staging", () => {
    const base = makeTempDir();
    const opts = makeOptions(base, {
      configDir: path.join(base, "Cfg A & B", "opencode config"),
      dataDir: path.join(base, "Data A & B", "orchestrator backlog"),
      opencodeDb: path.join(base, "Db A & B", "opencode.db"),
      bun: path.join(base, "Bun Tools & Co", "bun.exe"),
    });
    const result = installOpenCode(opts);
    const cfg = parsePatchedConfig(fs.readFileSync(result.configFile, "utf8")) as any;
    const command = cfg.mcp.servers.gobp.command as string[];
    expect(command[0]).toBe(opts.bun);
    expect(command[2]).toBe(`--data_dir=${opts.dataDir}`);
    expect(command[3]).toBe(`--opencode_db=${opts.opencodeDb}`);
    expect(fs.existsSync(path.join(opts.configDir, "plugins", "orchestrator-backlog", "index.ts"))).toBe(true);
    expect(fs.existsSync(path.join(opts.configDir, "skills", "gobp-backlog", "SKILL.md"))).toBe(true);
  });

  test("uninstall removes only managed plugin/skills/commands/config entry, supports dry-run, and leaves unrelated content intact", () => {
    const base = makeTempDir();
    const opts = makeOptions(base);
    fs.mkdirSync(opts.configDir, { recursive: true });
    const configPath = path.join(opts.configDir, "opencode.jsonc");
    const original = `{
  // keep comment
  "plugin": ["./plugins/oma/oma.ts"],
  "mcp": {
    "serena": { "type": "local", "command": ["oma", "bridge"], "enabled": true }
  },
  "agents": { "title": { "model": "openrouter/model" } }
}
`;
    fs.writeFileSync(configPath, original, "utf8");
    fs.mkdirSync(path.join(opts.configDir, "skills", "unrelated-skill"), { recursive: true });
    fs.writeFileSync(path.join(opts.configDir, "skills", "unrelated-skill", "SKILL.md"), "unrelated", "utf8");
    fs.mkdirSync(path.join(opts.configDir, "commands"), { recursive: true });
    fs.writeFileSync(path.join(opts.configDir, "commands", "review.md"), "unrelated command", "utf8");

    installOpenCode(opts);
    fs.writeFileSync(path.join(opts.dataDir, "backlog.json"), "{}", "utf8");
    const runePluginDir = path.join(opts.runeDataDir!, "plugins", "orchestrator-backlog");
    expect(fs.existsSync(path.join(runePluginDir, "plugin.toml"))).toBe(true);

    // Dry-run uninstall writes nothing.
    const dryUninstall = uninstallOpenCode({ ...opts, dryRun: true, uninstall: true });
    expect(dryUninstall.configChanged).toBe(true);
    expect(fs.existsSync(path.join(opts.configDir, "plugins", "orchestrator-backlog", "index.ts"))).toBe(true);
    expect(fs.existsSync(path.join(opts.configDir, "skills", "gobp-backlog", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(runePluginDir, "plugin.toml"))).toBe(true);
    const cfgStill = parseJsoncValue(fs.readFileSync(configPath, "utf8")) as any;
    expect(cfgStill.mcp.servers.gobp).toBeDefined();

    const result = uninstallOpenCode({ ...opts, uninstall: true });
    expect(result.uninstall).toBe(true);
    expect(result.configChanged).toBe(true);
    expect(fs.existsSync(path.join(opts.configDir, "plugins", "orchestrator-backlog"))).toBe(false);
    expect(fs.existsSync(runePluginDir)).toBe(false);
    for (const skill of ["gobp-backlog", "gobp-reply-agent", "gobp-review-policy", "gobp-stall-recovery", "gobp-target-route"]) {
      expect(fs.existsSync(path.join(opts.configDir, "skills", skill))).toBe(false);
    }
    for (const cmd of ["gobp-backlog.md", "gobp-orchestration.md", "gobp-reply-agent.md", "gobp-review-policy.md", "gobp-stall-recovery.md"]) {
      expect(fs.existsSync(path.join(opts.configDir, "commands", cmd))).toBe(false);
    }
    expect(fs.existsSync(path.join(opts.configDir, "skills", "unrelated-skill", "SKILL.md"))).toBe(true);
    expect(fs.readFileSync(path.join(opts.configDir, "commands", "review.md"), "utf8")).toBe("unrelated command");
    expect(fs.existsSync(path.join(opts.dataDir, "backlog.json"))).toBe(true); // user data untouched

    const afterText = fs.readFileSync(configPath, "utf8");
    expect(afterText).toContain("// keep comment");
    const afterCfg = parseJsoncValue(afterText) as any;
    expect(afterCfg.mcp.servers?.gobp).toBeUndefined();
    expect(afterCfg.mcp.serena).toEqual({ type: "local", command: ["oma", "bridge"], enabled: true });
    expect(afterCfg.plugin).toEqual(["./plugins/oma/oma.ts"]);
    expect(afterCfg.agents.title.model).toBe("openrouter/model");
    // Backups remain available for rollback.
    expect(listBackups(opts.configDir, "opencode.jsonc").length).toBe(1);

    // Uninstall is idempotent.
    const again = uninstallOpenCode({ ...opts, uninstall: true });
    expect(again.configChanged).toBe(false);
  });

  test("CLI arg parsing, defaults, bun resolution, and server config builder", () => {
    const parsed = parseInstallerArgs([
      "--config-dir",
      "/tmp/cfg dir",
      "--data-dir=/tmp/data",
      "--opencode-db",
      "/tmp/opencode.db",
      "--dry-run",
      "--uninstall",
      "--panel-port=43210",
    ]);
    expect(parsed).toEqual({
      help: false,
      dryRun: true,
      uninstall: true,
      configDir: "/tmp/cfg dir",
      dataDir: "/tmp/data",
      opencodeDb: "/tmp/opencode.db",
      panelPort: "43210",
    });
    expect(parseInstallerArgs(["--help"]).help).toBe(true);
    expect(() => parseInstallerArgs(["--bogus"])).toThrow(/Unknown flag/);
    expect(() => parseInstallerArgs(["--panel-port", "99999"])).toThrow(/Invalid --panel-port/);

    const env = { XDG_CONFIG_HOME: "/xdg/cfg", XDG_DATA_HOME: "/xdg/data" } as NodeJS.ProcessEnv;
    expect(getDefaultConfigDir(env)).toBe(path.join("/xdg/cfg", "opencode"));
    expect(getDefaultDataDir(env)).toBe(path.join("/xdg/data", "opencode", "orchestrator-backlog"));
    expect(getDefaultOpencodeDbPath(env)).toBe(path.join("/xdg/data", "opencode", "opencode.db"));
    expect(getDefaultDataDir({ GOBP_DATA_DIR: "/custom/data" } as NodeJS.ProcessEnv)).toBe("/custom/data");
    expect(getDefaultOpencodeDbPath({ GOBP_OPENCODE_DB: "/custom/oc.db" } as NodeJS.ProcessEnv)).toBe("/custom/oc.db");
    expect(resolveBunPath("/custom/bun", env)).toBe("/custom/bun");
    expect(resolveBunPath(undefined, { GOBP_BUN: "/env/bun" } as NodeJS.ProcessEnv)).toBe("/env/bun");

    const server = buildServerConfig({
      bun: "/bun",
      pluginDir: "/cfg/plugins/orchestrator-backlog",
      dataDir: "/data",
      opencodeDb: "/data/opencode.db",
      panelPort: "41735",
    });
    expect(server).toEqual({
      type: "local",
      command: [
        "/bun",
        path.join("/cfg/plugins/orchestrator-backlog", "dist", "server.mjs"),
        "--data_dir=/data",
        "--opencode_db=/data/opencode.db",
        "--surface=opencode",
      ],
      environment: { DO_NOT_TRACK: "1", GOBP_PANEL_PORT: "41735" },
      disabled: false,
      codemode: false,
      protocol: "legacy",
    });

    // Exported JSONC helpers remain usable independently.
    const doc = setJsoncValue('{\n  "a": 1\n}\n', ["b"], 2);
    expect(parseJsoncValue(doc)).toEqual({ a: 1, b: 2 });
    expect(parseJsoncValue(deleteJsoncProperty(doc, ["a"]))).toEqual({ b: 2 });
  });

  test("installs the Rune GUI plugin and seeds gui-bridge.json from panel.json; uninstall removes both", () => {
    const base = makeTempDir();
    const opts = makeOptions(base);
    fs.mkdirSync(opts.dataDir, { recursive: true });
    const panelJson = {
      schemaVersion: 1,
      service: "orchestrator-backlog-panel",
      host: "127.0.0.1",
      port: 41735,
      url: "http://127.0.0.1:41735",
      bootstrapUrl: `http://127.0.0.1:41735/?token=${"t".repeat(32)}`,
      token: "t".repeat(32),
      pid: 4321,
      startedAt: "2026-12-21T00:00:00.000Z",
    };
    fs.writeFileSync(path.join(opts.dataDir, "panel.json"), JSON.stringify(panelJson, null, 2), "utf8");

    const result = installOpenCode(opts);
    const runePluginDir = path.join(opts.runeDataDir!, "plugins", "orchestrator-backlog");
    expect(result.runeDataDir).toBe(path.resolve(opts.runeDataDir!));
    expect(result.runePluginDir).toBe(runePluginDir);
    expect(result.runePluginInstalled).toBe(true);
    const guiSourceFiles = walkFiles(path.join(REPO_ROOT, "gui"));
    expect(guiSourceFiles).toContain("plugin.toml");
    expect(guiSourceFiles).toContain("init.js");
    expect(walkFiles(runePluginDir)).toEqual(guiSourceFiles);

    const bridgePath = path.join(opts.runeDataDir!, "plugin-data", "orchestrator-backlog", "gui-bridge.json");
    expect(fs.existsSync(bridgePath)).toBe(true);
    const bridge = JSON.parse(fs.readFileSync(bridgePath, "utf8"));
    expect(bridge.service).toBe("orchestrator-backlog-panel");
    expect(bridge.token).toBe("t".repeat(32));
    expect(bridge.url).toBe(panelJson.url);
    expect(bridge.updatedAt).toBe(FIXED_DATE.toISOString());

    const manifest = JSON.parse(fs.readFileSync(path.join(result.pluginDir, ".gobp-install.json"), "utf8"));
    expect(manifest.runePluginDir).toBe(runePluginDir);
    expect(manifest.managedGuiFiles).toEqual(guiSourceFiles);

    expect(fs.readdirSync(opts.runeDataDir!).filter((n) => n.includes(".gobp-gui-"))).toEqual([]);
    expect(fs.readdirSync(path.join(opts.runeDataDir!, "plugins"))).toEqual(["orchestrator-backlog"]);

    const after = uninstallOpenCode({ ...opts, uninstall: true });
    expect(after.removed).toContain(runePluginDir);
    expect(after.removed).toContain(bridgePath);
    expect(fs.existsSync(runePluginDir)).toBe(false);
    expect(fs.existsSync(bridgePath)).toBe(false);
  });

  test("Rune GUI install: dry-run writes nothing; missing panel.json skips bridge seeding with a message", () => {
    const base = makeTempDir();
    const opts = makeOptions(base, { dryRun: true });
    const dry = installOpenCode(opts);
    expect(dry.runePluginDir).toBe(path.join(opts.runeDataDir!, "plugins", "orchestrator-backlog"));
    expect(dry.runePluginInstalled).toBe(false);
    expect(fs.existsSync(opts.runeDataDir!)).toBe(false);
    expect(dry.messages.some((m) => m.includes("Dry run: would install") && m.includes("Rune GUI"))).toBe(true);
    expect(dry.messages.some((m) => m.includes("Rune GUI bridge not seeded"))).toBe(true);

    const realBase = makeTempDir();
    const realOpts = makeOptions(realBase);
    const installed = installOpenCode(realOpts);
    expect(installed.runePluginInstalled).toBe(true);
    const bridgePath = path.join(realOpts.runeDataDir!, "plugin-data", "orchestrator-backlog", "gui-bridge.json");
    expect(fs.existsSync(bridgePath)).toBe(false);
    expect(installed.messages.some((m) => m.includes("Rune GUI bridge not seeded"))).toBe(true);
  });

  test("--rune-data-dir arg is parsed", () => {
    expect(parseInstallerArgs(["--rune-data-dir", "/tmp/rune data"])).toEqual({
      help: false,
      dryRun: false,
      uninstall: false,
      runeDataDir: "/tmp/rune data",
    });
    expect(parseInstallerArgs(["--rune-data-dir=/tmp/rune2"]).runeDataDir).toBe("/tmp/rune2");
  });

  test("installer honors GOBP_RUNE_DATA_DIR when runeDataDir is not passed explicitly", () => {
    const base = makeTempDir();
    const runeDir = path.join(base, "env rune data dir");
    const { runeDataDir: _omitted, ...rest } = makeOptions(base);
    const opts: InstallOptions = rest;
    const saved = process.env.GOBP_RUNE_DATA_DIR;
    process.env.GOBP_RUNE_DATA_DIR = runeDir;
    try {
      const result = installOpenCode(opts);
      expect(result.runeDataDir).toBe(path.resolve(runeDir));
      expect(result.runePluginDir).toBe(path.join(path.resolve(runeDir), "plugins", "orchestrator-backlog"));
      expect(result.runePluginInstalled).toBe(true);
      expect(fs.existsSync(path.join(runeDir, "plugins", "orchestrator-backlog", "plugin.toml"))).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.GOBP_RUNE_DATA_DIR;
      else process.env.GOBP_RUNE_DATA_DIR = saved;
    }
  });

  test("stages runtime, Rune GUI, and uninstall trash outside the watched plugins/ directories", () => {
    const base = makeTempDir();
    const opts = makeOptions(base);
    const configDir = path.resolve(opts.configDir);
    const runeDataDir = path.resolve(opts.runeDataDir!);
    const pluginsDir = path.join(configDir, "plugins");
    const runePluginsDir = path.join(runeDataDir, "plugins");
    const pluginDir = path.join(pluginsDir, "orchestrator-backlog");
    const runePluginDir = path.join(runePluginsDir, "orchestrator-backlog");
    // Pre-existing installs exercise the old-dir swap; stale files must be replaced.
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "stale.txt"), "old runtime", "utf8");
    fs.mkdirSync(runePluginDir, { recursive: true });
    fs.writeFileSync(path.join(runePluginDir, "stale.txt"), "old gui", "utf8");

    const originalRenameSync = fs.renameSync;
    const renameCalls: Array<[string, string]> = [];
    const installCalls: Array<[string, string]> = [];
    const uninstallCalls: Array<[string, string]> = [];
    const spy = spyOn(fs, "renameSync").mockImplementation((
      (from: Parameters<typeof fs.renameSync>[0], to: Parameters<typeof fs.renameSync>[1]) => {
        renameCalls.push([String(from), String(to)]);
        return originalRenameSync(from, to);
      }
    ) as typeof fs.renameSync);
    try {
      const result = installOpenCode(opts);
      expect(result.runePluginInstalled).toBe(true);
      installCalls.push(...renameCalls);
      renameCalls.length = 0;
      uninstallOpenCode({ ...opts, uninstall: true });
      uninstallCalls.push(...renameCalls);
    } finally {
      spy.mockRestore();
    }
    expect(fs.renameSync).toBe(originalRenameSync);

    const runtimeStage = installCalls.find(([from]) => from.includes(".orchestrator-backlog.stage-"));
    expect(runtimeStage).toBeDefined();
    expect(path.dirname(runtimeStage![0])).toBe(configDir);
    expect(runtimeStage![1]).toBe(pluginDir);
    const runtimeOld = installCalls.find(([, to]) => to.includes(".orchestrator-backlog.old-"));
    expect(runtimeOld).toBeDefined();
    expect(path.dirname(runtimeOld![1])).toBe(configDir);
    const guiStage = installCalls.find(([from]) => from.includes(".gobp-gui-stage-"));
    expect(guiStage).toBeDefined();
    expect(path.dirname(guiStage![0])).toBe(runeDataDir);
    expect(guiStage![1]).toBe(runePluginDir);
    const guiOld = installCalls.find(([, to]) => to.includes(".gobp-gui-old-"));
    expect(guiOld).toBeDefined();
    expect(path.dirname(guiOld![1])).toBe(runeDataDir);
    for (const [from, to] of installCalls) {
      for (const candidate of [from, to]) {
        // Any dot-prefixed staging/old/tmp entry must live outside both watched `plugins/` dirs.
        if (!path.basename(path.resolve(candidate)).startsWith(".")) continue;
        for (const watched of [pluginsDir, runePluginsDir]) {
          expect(path.resolve(candidate).startsWith(path.resolve(watched) + path.sep)).toBe(false);
        }
      }
    }

    const runtimeTrash = uninstallCalls.find(([, to]) => to.includes(".orchestrator-backlog.uninstall-"));
    expect(runtimeTrash).toBeDefined();
    expect(runtimeTrash![0]).toBe(pluginDir);
    expect(path.dirname(runtimeTrash![1])).toBe(configDir);
    const guiTrash = uninstallCalls.find(([from]) => from === runePluginDir);
    expect(guiTrash).toBeDefined();
    expect(guiTrash![1].includes(".orchestrator-backlog.uninstall-")).toBe(true);
    expect(path.dirname(guiTrash![1])).toBe(runeDataDir);

    expect(fs.existsSync(pluginDir)).toBe(false);
    expect(fs.existsSync(runePluginDir)).toBe(false);
    expect(fs.readdirSync(configDir).filter((name) => name.startsWith(".orchestrator-backlog."))).toEqual([]);
    expect(fs.readdirSync(runeDataDir).filter((name) => name.startsWith(".orchestrator-backlog."))).toEqual([]);
    expect(fs.readdirSync(pluginsDir).filter((name) => name.startsWith("."))).toEqual([]);
    expect(fs.readdirSync(runePluginsDir).filter((name) => name.startsWith("."))).toEqual([]);
  });
});
