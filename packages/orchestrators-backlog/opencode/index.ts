/**
 * OpenCode v2 plugin entry for Orchestrators & Backlog.
 *
 * Dependency-free: OpenCode 2.x loads `<config>/plugins/<dir>/index.ts` and expects a default export
 * `{ id, setup(ctx) }`. `setup` registers the bundled local MCP server (`gobp`) through the structural
 * `ctx.mcp.transform` editor API when the server is not already configured, and optionally exposes the
 * namespaced skills through `ctx.skill.transform`. Every registration is wrapped so a host shape mismatch can
 * never break plugin loading. File-based skills/commands are installed by `scripts/install-opencode.ts`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_ID = "orchestrator-backlog";
const MCP_SERVER_KEY = "gobp";
const SERVER_VERSION = "1.0.0";

interface McpEditorLike {
  get?: (name: string) => unknown;
  set?: (name: string, config: Record<string, unknown>) => void;
}

interface TransformDomainLike {
  transform?: (callback: (editor: any) => void | Promise<void>) => unknown;
}

interface OpenCodePluginContextLike {
  mcp?: TransformDomainLike;
  skill?: TransformDomainLike;
}

interface SkillInfoLike {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly autoinvoke: boolean;
  readonly path: string;
  readonly content: string;
}

function pluginDirectory(): string {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return process.cwd();
  }
}

function resolveConfigDirectory(pluginDir: string): string {
  const parent = path.dirname(pluginDir);
  if (path.basename(parent) === "plugins") {
    return path.dirname(parent);
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) {
    return path.join(xdgConfig, "opencode");
  }
  return path.join(os.homedir(), ".config", "opencode");
}

/** Matches the installer default: `$XDG_DATA_HOME/opencode/orchestrator-backlog` or `~/.local/share/opencode/orchestrator-backlog`. */
export function resolveDefaultDataDir(): string {
  const override = process.env.GOBP_DATA_DIR?.trim();
  if (override) {
    return override;
  }
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) {
    return path.join(xdg, "opencode", "orchestrator-backlog");
  }
  return path.join(os.homedir(), ".local", "share", "opencode", "orchestrator-backlog");
}

/** Matches the installer default: `$XDG_DATA_HOME/opencode/opencode.db` or `~/.local/share/opencode/opencode.db`. */
export function resolveDefaultOpencodeDbPath(): string {
  const override = process.env.GOBP_OPENCODE_DB?.trim();
  if (override) {
    return override;
  }
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) {
    return path.join(xdg, "opencode", "opencode.db");
  }
  return path.join(os.homedir(), ".local", "share", "opencode", "opencode.db");
}

function findWingetBun(): string | undefined {
  try {
    const localAppData = process.env.LOCALAPPDATA?.trim();
    if (!localAppData) return undefined;
    const packagesDir = path.join(localAppData, "Microsoft", "WinGet", "Packages");
    if (!fs.existsSync(packagesDir)) return undefined;
    const entries = fs.readdirSync(packagesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^Oven-sh\.Bun/i.test(entry.name)) continue;
      const packageDir = path.join(packagesDir, entry.name);
      const directCandidates = [
        path.join(packageDir, "bun-windows-x64", "bun.exe"),
        path.join(packageDir, "bun.exe"),
      ];
      for (const candidate of directCandidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
      try {
        for (const inner of fs.readdirSync(packageDir, { withFileTypes: true })) {
          if (!inner.isDirectory()) continue;
          const nested = path.join(packageDir, inner.name, "bun.exe");
          if (fs.existsSync(nested)) return nested;
        }
      } catch {
        // ignore unreadable package dir
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

/** Resolve a directly spawnable bun binary (important on Windows where `bun` is a `.cmd` shim). */
export function resolveBunCommand(): string {
  const override = process.env.GOBP_BUN?.trim();
  if (override) {
    return override;
  }
  if (process.platform === "win32") {
    const home = os.homedir();
    const candidates = [
      path.join(process.env.BUN_INSTALL?.trim() || path.join(home, ".bun"), "bin", "bun.exe"),
      path.join(home, ".bun", "bin", "bun.exe"),
      path.join(process.env.LOCALAPPDATA?.trim() || "", "Microsoft", "WinGet", "Links", "bun.exe"),
      path.join(home, ".local", "bin", "bun.exe"),
      findWingetBun(),
    ];
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return "bun";
  }
  const homeBun = path.join(os.homedir(), ".bun", "bin", "bun");
  return fs.existsSync(homeBun) ? homeBun : "bun";
}

function parseFrontmatter(markdown: string, fallbackName: string): { name: string; description: string } {
  const normalized = markdown.replace(/^\uFEFF/, "");
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { name: fallbackName, description: "" };
  }
  let name = fallbackName;
  let description = "";
  let inDescription = false;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "---") break;
    if (inDescription) {
      if (/^[ \t]+\S/.test(line) || line.trim().length > 0) {
        description = description ? `${description} ${line.trim()}` : line.trim();
        continue;
      }
      inDescription = false;
    }
    const nameMatch = /^name:\s*(.+)$/.exec(line);
    if (nameMatch?.[1]) {
      name = nameMatch[1].trim().replace(/^["']|["']$/g, "");
      continue;
    }
    const descMatch = /^description:\s*(.*)$/.exec(line);
    if (descMatch?.[1] !== undefined) {
      const rest = descMatch[1].trim();
      if (rest && rest !== ">" && rest !== "|") {
        description = rest.replace(/^["']|["']$/g, "");
      }
      inDescription = true;
    }
  }
  return { name, description };
}

function loadPluginSkills(pluginDir: string): SkillInfoLike[] {
  const skillsDir = path.join(pluginDir, "skills");
  if (!fs.existsSync(skillsDir)) return [];
  const out: SkillInfoLike[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(skillsDir, entry.name, "SKILL.md");
    if (!fs.existsSync(skillFile)) continue;
    try {
      const raw = fs.readFileSync(skillFile, "utf8").replace(/^\uFEFF/, "");
      const parsed = parseFrontmatter(raw, entry.name);
      const id = parsed.name || entry.name;
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) continue;
      const content = raw;
      out.push({
        id,
        name: id,
        description: parsed.description || id,
        autoinvoke: true,
        path: skillFile,
        content,
      });
    } catch {
      // skip unreadable skill
    }
  }
  return out;
}

export interface PluginSetupResult {
  readonly serverKey: string;
  readonly command: readonly string[];
  readonly registeredMcp: boolean;
  readonly existingMcp: boolean;
  readonly registeredSkills: readonly string[];
}

export function buildServerConfig(pluginDir: string, env: NodeJS.ProcessEnv = process.env): {
  command: string[];
  environment: Record<string, string>;
} {
  const serverPath = path.join(pluginDir, "dist", "server.mjs");
  const dataDir = resolveDataDirFromEnv(env);
  const opencodeDb = env.GOBP_OPENCODE_DB?.trim() || resolveOpencodeDbFromEnv(env);
  const bun = env.GOBP_BUN?.trim() || resolveBunCommand();
  return {
    command: [
      bun,
      serverPath,
      `--data_dir=${dataDir}`,
      `--opencode_db=${opencodeDb}`,
      "--surface=opencode",
    ],
    environment: { DO_NOT_TRACK: "1" },
  };
}

function resolveDataDirFromEnv(env: NodeJS.ProcessEnv): string {
  const override = env.GOBP_DATA_DIR?.trim();
  if (override) return override;
  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg) return path.join(xdg, "opencode", "orchestrator-backlog");
  return path.join(os.homedir(), ".local", "share", "opencode", "orchestrator-backlog");
}

function resolveOpencodeDbFromEnv(env: NodeJS.ProcessEnv): string {
  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg) return path.join(xdg, "opencode", "opencode.db");
  return path.join(os.homedir(), ".local", "share", "opencode", "opencode.db");
}

async function setup(ctx: OpenCodePluginContextLike): Promise<PluginSetupResult> {
  const pluginDir = pluginDirectory();
  const result: {
    serverKey: string;
    command: string[];
    registeredMcp: boolean;
    existingMcp: boolean;
    registeredSkills: string[];
  } = {
    serverKey: MCP_SERVER_KEY,
    command: [],
    registeredMcp: false,
    existingMcp: false,
    registeredSkills: [],
  };
  try {
    const mcp = ctx?.mcp;
    if (mcp && typeof mcp.transform === "function") {
      const cfg = buildServerConfig(pluginDir);
      result.command = cfg.command;
      await mcp.transform((editor: McpEditorLike) => {
        if (!editor || typeof editor.get !== "function" || typeof editor.set !== "function") {
          return;
        }
        if (editor.get(MCP_SERVER_KEY)) {
          result.existingMcp = true;
          return;
        }
        editor.set(MCP_SERVER_KEY, {
          type: "local",
          command: cfg.command,
          environment: cfg.environment,
          disabled: false,
          codemode: false,
          protocol: "legacy",
        });
        result.registeredMcp = true;
      });
    }
  } catch {
    // Never break plugin load because of MCP registration shape differences.
  }

  try {
    const skillDomain = ctx?.skill;
    if (skillDomain && typeof skillDomain.transform === "function") {
      const skills = loadPluginSkills(pluginDir);
      if (skills.length > 0) {
        await skillDomain.transform((editor: any) => {
          if (!editor || typeof editor.get !== "function" || typeof editor.add !== "function") return;
          for (const skill of skills) {
            try {
              if (editor.get(skill.id)) continue;
              editor.add({
                id: skill.id,
                name: skill.name,
                description: skill.description,
                autoinvoke: skill.autoinvoke,
                path: skill.path,
                content: skill.content,
              });
              result.registeredSkills.push(skill.id);
            } catch {
              // skip individual skill failures
            }
          }
        });
      }
    }
  } catch {
    // Optional skill registration is best-effort.
  }

  return result;
}

export default {
  id: PLUGIN_ID,
  async setup(ctx: OpenCodePluginContextLike): Promise<void> {
    await setup(ctx);
  },
  /** Legacy V1 object-loaders (OpenCode 1.18.29+ / Kilo) call `server()`; v2 ignores it. */
  async server(): Promise<Record<string, never>> {
    return {};
  },
};
