/**
 * OpenCode v2 installer for Orchestrators & Backlog.
 *
 * Stages the runtime plugin into `<configDir>/plugins/orchestrator-backlog/`, installs namespaced skills and
 * slash-command wrappers, and patches `opencode.jsonc` / `opencode.json` to register the canonical local MCP
 * server (`mcp.servers.gobp`) plus `experimental.mcp_apps`. Unrelated config keys, comments, and skills are
 * preserved. `--dry-run` writes nothing; `--uninstall` removes only this plugin's managed artifacts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  deepEqualJsonc,
  deleteJsoncProperty,
  getJsoncValue,
  parseJsonc,
  parseJsoncValue,
  setJsoncValue,
} from "./lib/jsonc-patch.ts";
import {
  GUI_BRIDGE_FILENAME,
  GUI_PLUGIN_ID,
  PANEL_DISCOVERY_FILENAME,
  parseGuiBridgeDiscovery,
  resolveRuneDataDir,
  writeGuiBridgeFile,
} from "../src/rune-gui-bridge.ts";

function readPackageVersion(): string {
  try {
    const raw = fs.readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // Report a clear error below rather than a hardcoded fallback version.
  }
  throw new Error("Unable to read orchestrator-backlog version from package.json");
}

export const PLUGIN_ID = "orchestrator-backlog";
export const MCP_SERVER_KEY = "gobp";
export const PLUGIN_VERSION = readPackageVersion();
export const MANAGED_MARKER = ".gobp-managed";
export const MANIFEST_FILENAME = ".gobp-install.json";

const CONFIG_FILE_CANDIDATES = ["opencode.json", "opencode.jsonc"] as const;
const DEFAULT_SKILL_NAMES = [
  "gobp-backlog",
  "gobp-reply-agent",
  "gobp-review-policy",
  "gobp-stall-recovery",
  "gobp-target-route",
] as const;
const DEFAULT_COMMAND_NAMES = [
  "gobp-backlog.md",
  "gobp-reply-agent.md",
  "gobp-review-policy.md",
  "gobp-stall-recovery.md",
  "gobp-orchestration.md",
] as const;

export interface InstallOptions {
  readonly configDir: string;
  readonly dataDir: string;
  readonly opencodeDb: string;
  readonly bun: string;
  readonly sourceDir: string;
  readonly dryRun: boolean;
  readonly uninstall: boolean;
  readonly panelPort?: string;
  /** OpenCode Desktop (Rune) data dir for the native GUI plugin; default: auto-detected channel. */
  readonly runeDataDir?: string;
  readonly now?: () => Date;
}

export interface InstallResult {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly uninstall: boolean;
  readonly configDir: string;
  readonly configFile: string;
  readonly configChanged: boolean;
  readonly configBackupPath?: string;
  readonly pluginDir: string;
  readonly pluginInstalled: boolean;
  readonly runeDataDir?: string;
  readonly runePluginDir?: string;
  readonly runePluginInstalled?: boolean;
  readonly skills: readonly string[];
  readonly commands: readonly string[];
  readonly removed: readonly string[];
  readonly messages: readonly string[];
}

export interface ParsedInstallerArgs {
  readonly help: boolean;
  readonly dryRun: boolean;
  readonly uninstall: boolean;
  readonly configDir?: string;
  readonly dataDir?: string;
  readonly opencodeDb?: string;
  readonly bun?: string;
  readonly sourceDir?: string;
  readonly panelPort?: string;
  readonly runeDataDir?: string;
}

function scriptSourceDir(): string {
  try {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  } catch {
    return process.cwd();
  }
}

function timestampSlug(date: Date): string {
  const pad = (n: number, width = 2): string => String(n).padStart(width, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
}

function isSafeSubpath(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function resolveConfigFile(configDir: string): { path: string; exists: boolean; chosen: "opencode.jsonc" | "opencode.json" } {
  // OpenCode's own Config.update writes the last existing file in [opencode.json, opencode.jsonc] order, so when
  // both exist `opencode.jsonc` is the live edit target. Otherwise patch whichever exists, or create `.jsonc`.
  const jsoncPath = path.join(configDir, "opencode.jsonc");
  const jsonPath = path.join(configDir, "opencode.json");
  if (fs.existsSync(jsoncPath) && fs.statSync(jsoncPath).isFile()) {
    return { path: jsoncPath, exists: true, chosen: "opencode.jsonc" };
  }
  if (fs.existsSync(jsonPath) && fs.statSync(jsonPath).isFile()) {
    return { path: jsonPath, exists: true, chosen: "opencode.json" };
  }
  return { path: jsoncPath, exists: false, chosen: "opencode.jsonc" };
}

const VALUE_FLAGS = new Set([
  "--config-dir",
  "--data-dir",
  "--opencode-db",
  "--bun",
  "--source-dir",
  "--panel-port",
  "--rune-data-dir",
]);

export function parseInstallerArgs(argv: readonly string[]): ParsedInstallerArgs {
  let help = false;
  let dryRun = false;
  let uninstall = false;
  let configDir: string | undefined;
  let dataDir: string | undefined;
  let opencodeDb: string | undefined;
  let bun: string | undefined;
  let sourceDir: string | undefined;
  let panelPort: string | undefined;
  let runeDataDir: string | undefined;

  const assign = (flag: string, value: string | undefined): void => {
    if (value === undefined || value.trim().length === 0) {
      throw new Error(`Missing value for ${flag}`);
    }
    const v = value.trim();
    switch (flag) {
      case "--config-dir":
        configDir = v;
        break;
      case "--data-dir":
        dataDir = v;
        break;
      case "--opencode-db":
        opencodeDb = v;
        break;
      case "--bun":
        bun = v;
        break;
      case "--source-dir":
        sourceDir = v;
        break;
      case "--panel-port": {
        const parsed = Number.parseInt(v, 10);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 65535) {
          throw new Error(`Invalid --panel-port: ${v}`);
        }
        panelPort = String(parsed);
        break;
      }
      case "--rune-data-dir":
        runeDataDir = v;
        break;
      default:
        throw new Error(`Unknown flag: ${flag}`);
    }
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--dry-run" || arg === "-n") {
      dryRun = true;
    } else if (arg === "--uninstall") {
      uninstall = true;
    } else if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        assign(arg.slice(0, eq), arg.slice(eq + 1));
      } else {
        if (!VALUE_FLAGS.has(arg)) {
          throw new Error(`Unknown flag: ${arg}`);
        }
        assign(arg, argv[i + 1]);
        i++;
      }
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return {
    help,
    dryRun,
    uninstall,
    ...(configDir !== undefined ? { configDir } : {}),
    ...(dataDir !== undefined ? { dataDir } : {}),
    ...(opencodeDb !== undefined ? { opencodeDb } : {}),
    ...(bun !== undefined ? { bun } : {}),
    ...(sourceDir !== undefined ? { sourceDir } : {}),
    ...(panelPort !== undefined ? { panelPort } : {}),
    ...(runeDataDir !== undefined ? { runeDataDir } : {}),
  };
}

export function resolveBunPath(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = explicit?.trim() || env.GOBP_BUN?.trim();
  if (override) {
    return override;
  }
  const home = os.homedir();
  if (process.platform === "win32") {
    const candidates: Array<string | undefined> = [
      path.join(env.BUN_INSTALL?.trim() || path.join(home, ".bun"), "bin", "bun.exe"),
      path.join(home, ".bun", "bin", "bun.exe"),
      path.join(env.LOCALAPPDATA?.trim() || "", "Microsoft", "WinGet", "Links", "bun.exe"),
      path.join(home, ".local", "bin", "bun.exe"),
    ];
    try {
      const localAppData = env.LOCALAPPDATA?.trim();
      if (localAppData) {
        const packagesDir = path.join(localAppData, "Microsoft", "WinGet", "Packages");
        if (fs.existsSync(packagesDir)) {
          for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || !/^Oven-sh\.Bun/i.test(entry.name)) continue;
            const pkgDir = path.join(packagesDir, entry.name);
            candidates.push(path.join(pkgDir, "bun-windows-x64", "bun.exe"), path.join(pkgDir, "bun.exe"));
            try {
              for (const inner of fs.readdirSync(pkgDir, { withFileTypes: true })) {
                if (inner.isDirectory()) candidates.push(path.join(pkgDir, inner.name, "bun.exe"));
              }
            } catch {
              // ignore
            }
          }
        }
      }
    } catch {
      // ignore
    }
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return "bun";
  }
  const candidates = [
    path.join(home, ".bun", "bin", "bun"),
    "/usr/local/bin/bun",
    "/usr/bin/bun",
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return "bun";
}

export function getDefaultConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) {
    return path.join(xdg, "opencode");
  }
  return path.join(os.homedir(), ".config", "opencode");
}

export function getDefaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.GOBP_DATA_DIR?.trim();
  if (override) return override;
  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg) return path.join(xdg, "opencode", "orchestrator-backlog");
  return path.join(os.homedir(), ".local", "share", "opencode", "orchestrator-backlog");
}

export function getDefaultOpencodeDbPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.GOBP_OPENCODE_DB?.trim();
  if (override) return override;
  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg) return path.join(xdg, "opencode", "opencode.db");
  return path.join(os.homedir(), ".local", "share", "opencode", "opencode.db");
}

export function buildServerConfig(opts: {
  bun: string;
  pluginDir: string;
  dataDir: string;
  opencodeDb: string;
  panelPort?: string;
}): Record<string, unknown> {
  const serverPath = path.join(opts.pluginDir, "dist", "server.mjs");
  return {
    type: "local",
    command: [
      opts.bun,
      serverPath,
      `--data_dir=${opts.dataDir}`,
      `--opencode_db=${opts.opencodeDb}`,
      "--surface=opencode",
    ],
    environment: {
      DO_NOT_TRACK: "1",
      ...(opts.panelPort !== undefined ? { GOBP_PANEL_PORT: opts.panelPort } : {}),
    },
    disabled: false,
    codemode: false,
    protocol: "legacy",
  };
}

function readTextIfExists(filePath: string): string | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

function listFilesRecursive(root: string, skipNames: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  if (!fs.existsSync(root)) return out;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipNames.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  };
  walk(root);
  out.sort();
  return out;
}

function copyFileWithDirs(source: string, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function copyDirRecursive(sourceDir: string, targetDir: string, skipNames: ReadonlySet<string> = new Set()): string[] {
  const copied: string[] = [];
  for (const sourceFile of listFilesRecursive(sourceDir, skipNames)) {
    const rel = path.relative(sourceDir, sourceFile);
    const target = path.join(targetDir, rel);
    copyFileWithDirs(sourceFile, target);
    copied.push(rel.split(path.sep).join("/"));
  }
  return copied;
}

function writeFileAtomic(target: string, content: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, "utf8");
  try {
    fs.renameSync(tmp, target);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw error;
  }
}

function listConfigBackups(configDir: string, configFileName: string): string[] {
  try {
    const prefix = `${configFileName}.gobp-backup-`;
    return fs
      .readdirSync(configDir)
      .filter((name) => name.startsWith(prefix))
      .sort();
  } catch {
    return [];
  }
}

function ensureConfigBackup(configDir: string, configFile: string, date: Date, dryRun: boolean): string | undefined {
  if (dryRun) return undefined;
  const configName = path.basename(configFile);
  const existing = listConfigBackups(configDir, configName);
  if (existing.length > 0) {
    return path.join(configDir, existing[0]!);
  }
  const backupPath = path.join(configDir, `${configName}.gobp-backup-${timestampSlug(date)}.bak`);
  fs.copyFileSync(configFile, backupPath);
  return backupPath;
}

interface PatchOutcome {
  readonly text: string;
  readonly changed: boolean;
}

function patchConfigTextForInstall(
  originalText: string | undefined,
  serverConfig: Record<string, unknown>,
): PatchOutcome {
  let text = originalText ?? "{}\n";
  const before = text;
  // Remove a legacy direct `mcp.gobp` entry if present so canonical `mcp.servers.gobp` is the single source.
  const legacyGobp = getJsoncValue(text, ["mcp", MCP_SERVER_KEY]);
  if (legacyGobp !== undefined) {
    text = deleteJsoncProperty(text, ["mcp", MCP_SERVER_KEY]);
  }
  const currentServer = getJsoncValue(text, ["mcp", "servers", MCP_SERVER_KEY]);
  if (!deepEqualJsonc(currentServer, serverConfig)) {
    text = setJsoncValue(text, ["mcp", "servers", MCP_SERVER_KEY], serverConfig);
  }
  const currentMcpApps = getJsoncValue(text, ["experimental", "mcp_apps"]);
  if (currentMcpApps !== true) {
    text = setJsoncValue(text, ["experimental", "mcp_apps"], true);
  }
  if (originalText === undefined && !text.endsWith("\n")) {
    text += "\n";
  }
  return { text, changed: text !== before || originalText === undefined };
}

function patchConfigTextForUninstall(originalText: string): PatchOutcome {
  let text = originalText;
  const before = text;
  if (getJsoncValue(text, ["mcp", "servers", MCP_SERVER_KEY]) !== undefined) {
    text = deleteJsoncProperty(text, ["mcp", "servers", MCP_SERVER_KEY]);
  }
  if (getJsoncValue(text, ["mcp", MCP_SERVER_KEY]) !== undefined) {
    text = deleteJsoncProperty(text, ["mcp", MCP_SERVER_KEY]);
  }
  return { text, changed: text !== before };
}

interface Manifest {
  readonly schemaVersion?: number;
  readonly pluginId?: string;
  readonly version?: string;
  readonly configFile?: string;
  readonly dataDir?: string;
  readonly opencodeDb?: string;
  readonly managedSkills?: readonly string[];
  readonly managedCommands?: readonly string[];
  readonly runePluginDir?: string;
  readonly managedGuiFiles?: readonly string[];
}

function readManifest(pluginDir: string): Manifest | null {
  try {
    const raw = readTextIfExists(path.join(pluginDir, MANIFEST_FILENAME));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Manifest;
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function validateSource(sourceDir: string): void {
  const required = [
    path.join("opencode", "index.ts"),
    path.join("dist", "server.mjs"),
    path.join("dist", "panel.html"),
    path.join("dist", "app.html"),
  ];
  const missing = required.filter((rel) => !fs.existsSync(path.join(sourceDir, rel)));
  if (missing.length > 0) {
    throw new Error(
      `Source bundle is incomplete (missing ${missing.join(", ")}). Run \`bun run build\` first.`,
    );
  }
}

function collectRuntimePlan(sourceDir: string, pluginDir: string): Array<{ source: string; rel: string }> {
  const plan: Array<{ source: string; rel: string }> = [];
  const addFile = (source: string, rel: string): void => {
    if (fs.existsSync(source) && fs.statSync(source).isFile()) {
      plan.push({ source, rel });
    }
  };
  const addDir = (sourceDirPath: string, relPrefix: string): void => {
    if (!fs.existsSync(sourceDirPath)) return;
    for (const file of listFilesRecursive(sourceDirPath, new Set(["node_modules", ".git"]))) {
      plan.push({ source: file, rel: path.join(relPrefix, path.relative(sourceDirPath, file)) });
    }
  };
  addFile(path.join(sourceDir, "opencode", "index.ts"), "index.ts");
  addFile(path.join(sourceDir, "dist", "server.mjs"), path.join("dist", "server.mjs"));
  addFile(path.join(sourceDir, "dist", "panel.html"), path.join("dist", "panel.html"));
  addFile(path.join(sourceDir, "dist", "app.html"), path.join("dist", "app.html"));
  addFile(path.join(sourceDir, "plugin.json"), "plugin.json");
  addFile(path.join(sourceDir, "package.json"), "package.json");
  addFile(path.join(sourceDir, "README.md"), "README.md");
  addFile(path.join(sourceDir, "mcp_config.json"), "mcp_config.json");
  addDir(path.join(sourceDir, "assets"), "assets");
  addDir(path.join(sourceDir, "bin"), "bin");
  addDir(path.join(sourceDir, "rules"), "rules");
  addDir(path.join(sourceDir, "opencode", "skills"), "skills");
  addDir(path.join(sourceDir, "opencode", "commands"), "commands");
  // Stable ordering, de-duped by relative path.
  const byRel = new Map<string, { source: string; rel: string }>();
  for (const item of plan) {
    if (!byRel.has(item.rel)) byRel.set(item.rel, item);
  }
  return [...byRel.values()].sort((a, b) => a.rel.localeCompare(b.rel)).map((item) => ({
    ...item,
    rel: isSafeSubpath(pluginDir, path.join(pluginDir, item.rel)) ? item.rel : path.basename(item.rel),
  }));
}

function listSourceSkillDirs(sourceDir: string): string[] {
  const dir = path.join(sourceDir, "opencode", "skills");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

function listSourceCommands(sourceDir: string): string[] {
  const dir = path.join(sourceDir, "opencode", "commands");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
    .map((entry) => entry.name)
    .sort();
}

function installSkillsAndCommands(
  opts: InstallOptions,
  sourceDir: string,
  configDir: string,
  pluginDir: string,
  date: Date,
  result: {
    skills: string[];
    commands: string[];
    messages: string[];
  },
): void {
  const skillsTargetRoot = path.join(configDir, "skills");
  const commandsTargetRoot = path.join(configDir, "commands");
  const backupsRoot = path.join(configDir, ".gobp-backups");

  for (const skillName of listSourceSkillDirs(sourceDir)) {
    const sourceSkillDir = path.join(sourceDir, "opencode", "skills", skillName);
    const targetSkillDir = path.join(skillsTargetRoot, skillName);
    if (!isSafeSubpath(skillsTargetRoot, targetSkillDir)) continue;
    if (opts.dryRun) {
      result.skills.push(skillName);
      continue;
    }
    fs.mkdirSync(skillsTargetRoot, { recursive: true });
    const stageDir = path.join(skillsTargetRoot, `.${skillName}.stage-${process.pid}-${Date.now()}`);
    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.mkdirSync(stageDir, { recursive: true });
    copyDirRecursive(sourceSkillDir, stageDir, new Set(["node_modules", ".git"]));
    fs.writeFileSync(
      path.join(stageDir, MANAGED_MARKER),
      `${JSON.stringify({ pluginId: PLUGIN_ID, name: skillName, version: PLUGIN_VERSION }, null, 2)}\n`,
      "utf8",
    );
    if (fs.existsSync(targetSkillDir)) {
      const backupDir = path.join(backupsRoot, "skills");
      fs.mkdirSync(backupDir, { recursive: true });
      const backupPath = path.join(backupDir, `${skillName}-${timestampSlug(date)}`);
      fs.renameSync(targetSkillDir, backupPath);
      result.messages.push(`Backed up existing skill '${skillName}' to ${backupPath}`);
    }
    fs.renameSync(stageDir, targetSkillDir);
    result.skills.push(skillName);
  }

  for (const commandName of listSourceCommands(sourceDir)) {
    const sourceCommand = path.join(sourceDir, "opencode", "commands", commandName);
    const targetCommand = path.join(commandsTargetRoot, commandName);
    if (!isSafeSubpath(commandsTargetRoot, targetCommand)) continue;
    if (opts.dryRun) {
      result.commands.push(commandName);
      continue;
    }
    fs.mkdirSync(commandsTargetRoot, { recursive: true });
    if (fs.existsSync(targetCommand)) {
      const existing = readTextIfExists(targetCommand);
      const incoming = readTextIfExists(sourceCommand);
      if (existing === incoming) {
        result.commands.push(commandName);
        continue;
      }
      const backupDir = path.join(backupsRoot, "commands");
      fs.mkdirSync(backupDir, { recursive: true });
      const backupPath = path.join(backupDir, `${commandName}.${timestampSlug(date)}`);
      fs.copyFileSync(targetCommand, backupPath);
      result.messages.push(`Backed up existing command '${commandName}' to ${backupPath}`);
    }
    const tmp = path.join(commandsTargetRoot, `.${commandName}.tmp-${process.pid}-${Date.now()}`);
    fs.copyFileSync(sourceCommand, tmp);
    fs.renameSync(tmp, targetCommand);
    result.commands.push(commandName);
  }
}

function writeConfigIfChanged(
  opts: InstallOptions,
  configDir: string,
  configFile: string,
  outcome: PatchOutcome,
  date: Date,
): { changed: boolean; backupPath?: string } {
  if (!outcome.changed) {
    return { changed: false };
  }
  if (opts.dryRun) {
    return { changed: true };
  }
  const existed = fs.existsSync(configFile);
  const backupPath = existed ? ensureConfigBackup(configDir, configFile, date, false) : undefined;
  writeFileAtomic(configFile, outcome.text);
  return { changed: true, ...(backupPath !== undefined ? { backupPath } : {}) };
}

function listSourceGuiFiles(sourceDir: string): string[] {
  const guiDir = path.join(sourceDir, "gui");
  if (!fs.existsSync(guiDir) || !fs.statSync(guiDir).isDirectory()) return [];
  return listFilesRecursive(guiDir, new Set(["node_modules", ".git"]))
    .map((file) => path.relative(guiDir, file).split(path.sep).join("/"))
    .sort();
}

function hasRuneGuiPluginSource(sourceDir: string): boolean {
  return (
    fs.existsSync(path.join(sourceDir, "gui", "plugin.toml")) &&
    fs.existsSync(path.join(sourceDir, "gui", "init.js"))
  );
}

function installRuneGuiPlugin(
  options: InstallOptions,
  sourceDir: string,
  runeDataDir: string,
  runePluginDir: string,
  messages: string[],
): { installed: boolean; files: string[] } {
  if (!hasRuneGuiPluginSource(sourceDir)) {
    messages.push("Rune GUI plugin source (gui/plugin.toml + gui/init.js) not found; skipped Rune GUI plugin install.");
    return { installed: false, files: [] };
  }
  const files = listSourceGuiFiles(sourceDir);
  const pluginsRoot = path.join(runeDataDir, "plugins");
  if (options.dryRun) {
    messages.push(`Dry run: would install ${files.length} Rune GUI file(s) to ${runePluginDir}`);
    return { installed: false, files };
  }
  fs.mkdirSync(pluginsRoot, { recursive: true });
  const stageDir = path.join(runeDataDir, `.gobp-gui-stage-${process.pid}-${Date.now()}`);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  try {
    for (const rel of files) {
      const parts = rel.split("/");
      const source = path.join(sourceDir, "gui", ...parts);
      const target = path.join(stageDir, ...parts);
      if (!isSafeSubpath(stageDir, target)) {
        throw new Error(`Unsafe Rune GUI path: ${rel}`);
      }
      copyFileWithDirs(source, target);
    }
    if (!isSafeSubpath(pluginsRoot, runePluginDir)) {
      throw new Error(`Unsafe Rune plugin dir: ${runePluginDir}`);
    }
    let oldDir: string | undefined;
    if (fs.existsSync(runePluginDir)) {
      oldDir = path.join(runeDataDir, `.gobp-gui-old-${process.pid}-${Date.now()}`);
      fs.renameSync(runePluginDir, oldDir);
    }
    try {
      fs.renameSync(stageDir, runePluginDir);
    } catch (error) {
      if (oldDir && !fs.existsSync(runePluginDir)) {
        try {
          fs.renameSync(oldDir, runePluginDir);
        } catch {
          // ignore restore failure
        }
      }
      throw error;
    }
    if (oldDir) {
      fs.rmSync(oldDir, { recursive: true, force: true });
    }
    messages.push(`Installed ${files.length} Rune GUI file(s) to ${runePluginDir}`);
    return { installed: true, files };
  } catch (error) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw error;
  }
}

function seedRuneGuiBridge(
  options: InstallOptions,
  runeDataDir: string,
  date: Date,
  messages: string[],
): string | undefined {
  const discoveryPath = path.join(options.dataDir, PANEL_DISCOVERY_FILENAME);
  let parsed: unknown;
  try {
    parsed = fs.existsSync(discoveryPath)
      ? JSON.parse(fs.readFileSync(discoveryPath, "utf8").replace(/^\uFEFF/, ""))
      : undefined;
  } catch {
    parsed = undefined;
  }
  const record = parseGuiBridgeDiscovery(parsed, date.toISOString());
  if (record === null) {
    messages.push(
      `Rune GUI bridge not seeded (no live ${PANEL_DISCOVERY_FILENAME} in ${options.dataDir}); the gobp server writes ${GUI_BRIDGE_FILENAME} when it starts.`,
    );
    return undefined;
  }
  const pluginDataDir = path.join(runeDataDir, "plugin-data", GUI_PLUGIN_ID);
  const bridgePath = path.join(pluginDataDir, GUI_BRIDGE_FILENAME);
  if (options.dryRun) {
    messages.push(`Dry run: would seed Rune GUI bridge ${bridgePath} from ${discoveryPath}`);
    return undefined;
  }
  const written = writeGuiBridgeFile(pluginDataDir, record);
  if (written) {
    messages.push(`Seeded Rune GUI bridge ${written} from ${discoveryPath}`);
    return written;
  }
  messages.push(`Could not write Rune GUI bridge in ${pluginDataDir}`);
  return undefined;
}

export function installOpenCode(options: InstallOptions): InstallResult {
  const date = (options.now ?? (() => new Date()))();
  const configDir = path.resolve(options.configDir);
  const pluginDir = path.join(configDir, "plugins", PLUGIN_ID);
  const sourceDir = path.resolve(options.sourceDir);
  validateSource(sourceDir);
  const configTarget = resolveConfigFile(configDir);

  const skills: string[] = [];
  const commands: string[] = [];
  const messages: string[] = [];
  const runtimePlan = collectRuntimePlan(sourceDir, pluginDir);
  const runeDataDir = options.runeDataDir !== undefined ? path.resolve(options.runeDataDir) : resolveRuneDataDir();
  const runePluginDir = runeDataDir !== undefined ? path.join(runeDataDir, "plugins", GUI_PLUGIN_ID) : undefined;
  const runeGuiPlanned = runePluginDir !== undefined && hasRuneGuiPluginSource(sourceDir) ? listSourceGuiFiles(sourceDir) : [];

  // Plan config patch before writing anything (so dry-run can report exact outcome).
  const originalConfig = configTarget.exists ? readTextIfExists(configTarget.path) : undefined;
  if (configTarget.exists && originalConfig === undefined) {
    throw new Error(`Cannot read existing config file: ${configTarget.path}`);
  }
  const serverConfig = buildServerConfig({
    bun: options.bun,
    pluginDir,
    dataDir: options.dataDir,
    opencodeDb: options.opencodeDb,
    ...(options.panelPort !== undefined ? { panelPort: options.panelPort } : {}),
  });
  let configOutcome: PatchOutcome;
  try {
    configOutcome = patchConfigTextForInstall(originalConfig, serverConfig);
  } catch (error) {
    throw new Error(
      `Failed to patch ${configTarget.path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!options.dryRun) {
    // Stage the runtime outside `plugins/`: OpenCode's plugin watcher scans that folder, tries to
    // load the staging directory mid-install, and holds file handles that make the swap fail on
    // Windows (EPERM). A sibling of `plugins/` is on the same volume and stays invisible to it.
    const pluginsRoot = path.join(configDir, "plugins");
    fs.mkdirSync(pluginsRoot, { recursive: true });
    const stageDir = path.join(configDir, `.${PLUGIN_ID}.stage-${process.pid}-${Date.now()}`);
    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.mkdirSync(stageDir, { recursive: true });
    try {
      for (const item of runtimePlan) {
        copyFileWithDirs(item.source, path.join(stageDir, item.rel));
      }
      const manifest = {
        schemaVersion: 1,
        pluginId: PLUGIN_ID,
        version: PLUGIN_VERSION,
        installedAt: date.toISOString(),
        configFile: configTarget.path,
        dataDir: options.dataDir,
        opencodeDb: options.opencodeDb,
        managedSkills: listSourceSkillDirs(sourceDir),
        managedCommands: listSourceCommands(sourceDir),
        ...(runePluginDir !== undefined && runeGuiPlanned.length > 0
          ? { runePluginDir, managedGuiFiles: runeGuiPlanned }
          : {}),
      };
      fs.writeFileSync(path.join(stageDir, MANIFEST_FILENAME), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      let oldDir: string | undefined;
      if (fs.existsSync(pluginDir)) {
        oldDir = path.join(configDir, `.${PLUGIN_ID}.old-${process.pid}-${Date.now()}`);
        fs.renameSync(pluginDir, oldDir);
      }
      try {
        fs.renameSync(stageDir, pluginDir);
      } catch (error) {
        if (oldDir && !fs.existsSync(pluginDir)) {
          try {
            fs.renameSync(oldDir, pluginDir);
          } catch {
            // ignore restore failure
          }
        }
        throw error;
      }
      if (oldDir) {
        fs.rmSync(oldDir, { recursive: true, force: true });
      }
    } catch (error) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      throw error;
    }
  }

  installSkillsAndCommands(options, sourceDir, configDir, pluginDir, date, { skills, commands, messages });

  let configChanged = false;
  let backupPath: string | undefined;
  if (!options.dryRun) {
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(options.dataDir, { recursive: true });
    const written = writeConfigIfChanged(options, configDir, configTarget.path, configOutcome, date);
    configChanged = written.changed;
    backupPath = written.backupPath;
  } else {
    configChanged = configOutcome.changed;
  }

  messages.push(
    options.dryRun
      ? `Dry run: would install ${runtimePlan.length} runtime file(s) to ${pluginDir}`
      : `Installed ${runtimePlan.length} runtime file(s) to ${pluginDir}`,
  );
  messages.push(
    configChanged
      ? `${options.dryRun ? "Would update" : "Updated"} ${configTarget.path} (mcp.servers.${MCP_SERVER_KEY}, experimental.mcp_apps)`
      : `${configTarget.path} already up to date`,
  );
  if (backupPath) {
    messages.push(`Config backup: ${backupPath}`);
  }

  let runePluginInstalled = false;
  if (runeDataDir !== undefined && runePluginDir !== undefined) {
    const guiResult = installRuneGuiPlugin(options, sourceDir, runeDataDir, runePluginDir, messages);
    runePluginInstalled = guiResult.installed;
    seedRuneGuiBridge(options, runeDataDir, date, messages);
  } else {
    messages.push(
      "OpenCode Desktop (Rune) data dir not found; skipped Rune GUI plugin install (pass --rune-data-dir to install).",
    );
  }

  return {
    ok: true,
    dryRun: options.dryRun,
    uninstall: false,
    configDir,
    configFile: configTarget.path,
    configChanged,
    ...(backupPath !== undefined ? { configBackupPath: backupPath } : {}),
    pluginDir,
    pluginInstalled: options.dryRun ? false : fs.existsSync(pluginDir),
    ...(runeDataDir !== undefined ? { runeDataDir } : {}),
    ...(runePluginDir !== undefined ? { runePluginDir } : {}),
    ...(runePluginDir !== undefined ? { runePluginInstalled } : {}),
    skills,
    commands,
    removed: [],
    messages,
  };
}

export function uninstallOpenCode(options: InstallOptions): InstallResult {
  const date = (options.now ?? (() => new Date()))();
  const configDir = path.resolve(options.configDir);
  const pluginDir = path.join(configDir, "plugins", PLUGIN_ID);
  const removed: string[] = [];
  const messages: string[] = [];
  const manifest = readManifest(pluginDir);
  const managedSkills =
    manifest?.managedSkills && manifest.managedSkills.length > 0 ? manifest.managedSkills : [...DEFAULT_SKILL_NAMES];
  const managedCommands =
    manifest?.managedCommands && manifest.managedCommands.length > 0 ? manifest.managedCommands : [...DEFAULT_COMMAND_NAMES];
  const runeDataDir =
    options.runeDataDir !== undefined
      ? path.resolve(options.runeDataDir)
      : manifest?.runePluginDir
        ? path.resolve(manifest.runePluginDir, "..", "..")
        : resolveRuneDataDir();
  const runePluginDir = runeDataDir !== undefined ? path.join(runeDataDir, "plugins", GUI_PLUGIN_ID) : undefined;

  const configTarget = resolveConfigFile(configDir);
  let configOutcome: PatchOutcome = { text: "", changed: false };
  if (configTarget.exists) {
    const originalConfig = readTextIfExists(configTarget.path);
    if (originalConfig !== undefined) {
      try {
        configOutcome = patchConfigTextForUninstall(originalConfig);
      } catch (error) {
        throw new Error(
          `Failed to patch ${configTarget.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  let configChanged = false;
  let backupPath: string | undefined;
  if (configOutcome.changed) {
    if (options.dryRun) {
      configChanged = true;
    } else {
      const written = writeConfigIfChanged(options, configDir, configTarget.path, configOutcome, date);
      configChanged = written.changed;
      backupPath = written.backupPath;
    }
  }

  if (!options.dryRun) {
    if (fs.existsSync(pluginDir)) {
      // Sibling of `plugins/` (same volume, invisible to OpenCode's plugin watcher), matching the install swap.
      const trash = path.join(configDir, `.${PLUGIN_ID}.uninstall-${process.pid}-${Date.now()}`);
      try {
        fs.renameSync(pluginDir, trash);
        fs.rmSync(trash, { recursive: true, force: true });
      } catch {
        fs.rmSync(pluginDir, { recursive: true, force: true });
      }
    }
  }
  removed.push(pluginDir);

  const skillsRoot = path.join(configDir, "skills");
  for (const skillName of managedSkills) {
    if (!/^[a-zA-Z0-9._-]+$/.test(skillName)) continue;
    const skillDir = path.join(skillsRoot, skillName);
    if (!isSafeSubpath(skillsRoot, skillDir)) continue;
    if (!fs.existsSync(skillDir)) continue;
    // Only remove skills that still carry our managed marker; preserve anything the user replaced.
    if (!fs.existsSync(path.join(skillDir, MANAGED_MARKER))) continue;
    if (!options.dryRun) {
      fs.rmSync(skillDir, { recursive: true, force: true });
    }
    removed.push(skillDir);
  }

  const commandsRoot = path.join(configDir, "commands");
  for (const commandName of managedCommands) {
    if (!/^[a-zA-Z0-9._-]+\.md$/i.test(commandName)) continue;
    const commandFile = path.join(commandsRoot, commandName);
    if (!isSafeSubpath(commandsRoot, commandFile)) continue;
    if (!fs.existsSync(commandFile)) continue;
    if (!options.dryRun) {
      fs.rmSync(commandFile, { force: true });
    }
    removed.push(commandFile);
  }

  if (runeDataDir !== undefined && runePluginDir !== undefined) {
    if (fs.existsSync(runePluginDir)) {
      if (!options.dryRun) {
        const trash = path.join(runeDataDir, `.${GUI_PLUGIN_ID}.uninstall-${process.pid}-${Date.now()}`);
        try {
          fs.renameSync(runePluginDir, trash);
          fs.rmSync(trash, { recursive: true, force: true });
        } catch {
          fs.rmSync(runePluginDir, { recursive: true, force: true });
        }
      }
      removed.push(runePluginDir);
    }
    const bridgePath = path.join(runeDataDir, "plugin-data", GUI_PLUGIN_ID, GUI_BRIDGE_FILENAME);
    if (fs.existsSync(bridgePath)) {
      if (!options.dryRun) {
        fs.rmSync(bridgePath, { force: true });
      }
      removed.push(bridgePath);
    }
  }

  messages.push(
    options.dryRun
      ? `Dry run: would remove plugin, managed skills/commands, Rune GUI plugin, and mcp.servers.${MCP_SERVER_KEY}`
      : `Removed plugin, managed skills/commands, Rune GUI plugin, and mcp.servers.${MCP_SERVER_KEY}`,
  );
  messages.push("User data directory and backups were left untouched.");
  if (backupPath) {
    messages.push(`Config backup: ${backupPath}`);
  }

  return {
    ok: true,
    dryRun: options.dryRun,
    uninstall: true,
    configDir,
    configFile: configTarget.path,
    configChanged,
    ...(backupPath !== undefined ? { configBackupPath: backupPath } : {}),
    pluginDir,
    pluginInstalled: false,
    ...(runeDataDir !== undefined ? { runeDataDir } : {}),
    ...(runePluginDir !== undefined ? { runePluginDir } : {}),
    ...(runePluginDir !== undefined ? { runePluginInstalled: false } : {}),
    skills: [],
    commands: [],
    removed,
    messages,
  };
}

function printHelp(): void {
  process.stdout.write(
    [
      "Usage: bun scripts/install-opencode.ts [options]",
      "",
      "Options:",
      "  --config-dir <path>    OpenCode config dir (default: $XDG_CONFIG_HOME/opencode or ~/.config/opencode)",
      "  --data-dir <path>      Orchestrator Backlog data dir (default: ~/.local/share/opencode/orchestrator-backlog)",
      "  --opencode-db <path>   OpenCode SQLite DB (default: ~/.local/share/opencode/opencode.db)",
      "  --bun <path>           Bun executable for the MCP command (default: auto-resolved)",
      "  --panel-port <port>    Optional GOBP_PANEL_PORT for the standalone browser panel (default: 41735)",
      "  --rune-data-dir <path> OpenCode Desktop (Rune) data dir for the native GUI plugin (default: auto-detected rune-opencode* channel)",
      "  --source-dir <path>    Repo/build source directory (default: this script's parent repo)",
      "  --dry-run              Show what would change without writing anything",
      "  --uninstall            Remove only this plugin's managed plugin/skills/commands/config entry",
      "  --help                 Show this help",
      "",
    ].join("\n"),
  );
}

function printResult(result: InstallResult): void {
  const action = result.uninstall ? "Uninstall" : result.configChanged ? "Install" : "Install (no-op)";
  process.stdout.write(`${action}${result.dryRun ? " [dry-run]" : ""}\n`);
  process.stdout.write(`  pluginDir: ${result.pluginDir}\n`);
  if (result.runePluginDir !== undefined) process.stdout.write(`  runePluginDir: ${result.runePluginDir}\n`);
  process.stdout.write(`  configFile: ${result.configFile}${result.configChanged ? " (changed)" : " (unchanged)"}\n`);
  if (result.skills.length > 0) process.stdout.write(`  skills: ${result.skills.join(", ")}\n`);
  if (result.commands.length > 0) process.stdout.write(`  commands: ${result.commands.join(", ")}\n`);
  for (const message of result.messages) {
    process.stdout.write(`  - ${message}\n`);
  }
}

function normalizeEntry(p: string): string {
  try {
    const real = (fs.realpathSync.native ?? fs.realpathSync)(path.resolve(p));
    return process.platform === "win32" ? real.toLowerCase() : real;
  } catch {
    const resolved = path.resolve(p);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }
}

function runCli(argv: readonly string[]): number {
  let args: ParsedInstallerArgs;
  try {
    args = parseInstallerArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (args.help) {
    printHelp();
    return 0;
  }
  const sourceDir = args.sourceDir ?? scriptSourceDir();
  const options: InstallOptions = {
    configDir: args.configDir ?? getDefaultConfigDir(),
    dataDir: args.dataDir ?? getDefaultDataDir(),
    opencodeDb: args.opencodeDb ?? getDefaultOpencodeDbPath(),
    bun: resolveBunPath(args.bun),
    sourceDir,
    dryRun: args.dryRun,
    uninstall: args.uninstall,
    ...(args.panelPort !== undefined ? { panelPort: args.panelPort } : {}),
    ...(args.runeDataDir !== undefined ? { runeDataDir: args.runeDataDir } : {}),
  };
  const result = args.uninstall ? uninstallOpenCode(options) : installOpenCode(options);
  printResult(result);
  return 0;
}

const isDirectRun = (() => {
  const entry = process.argv[1];
  if (typeof entry !== "string" || entry.length === 0) return false;
  try {
    return normalizeEntry(entry) === normalizeEntry(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  try {
    process.exit(runCli(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`gobp install failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

// Exposed for tests that want to assert config parsing behavior on patched output.
export function parsePatchedConfig(text: string): unknown {
  parseJsonc(text);
  return parseJsoncValue(text);
}
