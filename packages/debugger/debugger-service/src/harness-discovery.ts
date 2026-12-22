import { existsSync } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";
import { runCommandBounded } from "./harness-prober.ts";

export type HarnessKind = "tui" | "gui" | "engine";
export type DiscoverySurface = "windows" | "path" | "wsl" | "docker";

export interface HarnessProcessInfo {
  surface: DiscoverySurface;
  name: string;
  pid?: number;
  commandLine?: string;
  windowTitle?: string;
  distro?: string;
  container?: string;
}

export interface HarnessContainerInfo {
  name: string;
  image: string;
  status: string;
  command?: string;
  processes?: string[];
}

export interface DetectedHarness {
  id: string;
  name: string;
  kind: HarnessKind;
  supported: boolean;
  supportReason: string;
  debugCapabilities: string[];
  installed: boolean;
  running: boolean;
  version: string | null;
  surfaces: DiscoverySurface[];
  executables: string[];
  installPaths: string[];
  processes: HarnessProcessInfo[];
  containers: HarnessContainerInfo[];
  wslDistros: string[];
  aliases: string[];
  dynamic?: boolean;
}

export interface HarnessDiscoveryResult {
  ok: true;
  discoveredAt: string;
  durationMs: number;
  cached: boolean;
  summary: {
    total: number;
    supported: number;
    unsupported: number;
    running: number;
    installed: number;
  };
  harnesses: DetectedHarness[];
  sources: {
    windowsProcesses: number;
    windowsInstallDirs: number;
    wslDistros: string[];
    wslProcesses: number;
    dockerContainers: number;
    dockerImages: number;
    dockerAvailable: boolean;
  };
  warnings: string[];
}

export interface AttachRecord {
  harnessId: string;
  name: string;
  kind: HarnessKind;
  supported: boolean;
  attachedAt: string;
  surface?: DiscoverySurface;
  note?: string;
}

interface CatalogEntry {
  id: string;
  name: string;
  kind: HarnessKind;
  supported: boolean;
  supportReason: string;
  debugCapabilities: string[];
  aliases?: string[];
  commands?: string[];
  versionArgs?: string[];
  processNames?: string[];
  excludeCommandPatterns?: string[];
  commandPatterns?: string[];
  guiPaths?: string[];
  dirPatterns?: string[];
  containerPatterns?: string[];
  imagePatterns?: string[];
}

export const HARNESS_CATALOG: CatalogEntry[] = [
  {
    id: "opencode-tui",
    name: "OpenCode (TUI)",
    kind: "tui",
    supported: true,
    supportReason: "OpenCode hooks, session events, server API, and Moore reverse-drive step ingestion.",
    debugCapabilities: ["hooks", "mcp", "server-api", "session-events", "breakpoints", "reverse-drive"],
    aliases: ["opencode", "opencode-cli"],
    commands: ["opencode"],
    processNames: ["^opencode(-cli)?(\\.exe)?$"],
    excludeCommandPatterns: ["\\bserve\\b", "opencode-pty"],
  },
  {
    id: "opencode-gui",
    name: "OpenCode (GUI)",
    kind: "gui",
    supported: true,
    supportReason: "OpenCode Desktop (Rune) shares the OpenCode server and terminal-side Moore plugin.",
    debugCapabilities: ["hooks", "mcp", "server-api", "session-events", "breakpoints", "embedded-web"],
    aliases: ["opencode-desktop", "opencode"],
    guiPaths: [
      "%LOCALAPPDATA%/Programs/ai.opencode.desktop/opencode-desktop.exe",
      "%LOCALAPPDATA%/ai.opencode.desktop/opencode-desktop.exe",
    ],
    dirPatterns: ["^ai\\.opencode\\.desktop$"],
    processNames: ["^opencode-desktop(\\.exe)?$"],
  },
  {
    id: "opencode-server",
    name: "OpenCode Server (engine)",
    kind: "engine",
    supported: true,
    supportReason: "OpenCode HTTP/SSE server; Moore Automata drives it through hooks and session events.",
    debugCapabilities: ["server-api", "sse-events", "session-tree", "hooks", "mcp"],
    aliases: ["opencode", "opencode-cli"],
    commands: ["opencode"],
    processNames: ["^opencode-pty(\\.exe)?$"],
    commandPatterns: ["opencode(-cli)?(\\.exe)?\"?\\s+serve"],
    containerPatterns: ["opencode"],
    imagePatterns: ["opencode"],
  },
  {
    id: "claude-code-tui",
    name: "Claude Code (TUI)",
    kind: "tui",
    supported: true,
    supportReason: "Claude stream-json step debugger, PreToolUse/PostToolUse hooks, and breakpoint bridge.",
    debugCapabilities: ["hooks", "mcp", "stream-json", "control-request", "breakpoints", "sessions"],
    aliases: ["claude", "claude-code"],
    commands: ["claude", "claude-code"],
    processNames: ["^claude(-code)?(\\.exe)?$"],
  },
  {
    id: "claude-gui",
    name: "Claude (GUI)",
    kind: "gui",
    supported: true,
    supportReason: "Claude Desktop sessions map to the Claude Code hook/stream-json adapter.",
    debugCapabilities: ["hooks", "stream-json", "breakpoints"],
    aliases: ["claude", "claude-desktop"],
    guiPaths: ["%LOCALAPPDATA%/AnthropicClaude/claude.exe", "%LOCALAPPDATA%/Programs/Claude/Claude.exe"],
    dirPatterns: ["^AnthropicClaude$"],
    processNames: ["^claude(\\.exe)?$"],
    commandPatterns: ["AnthropicClaude[\\\\/]+claude\\.exe", "Programs[\\\\/]+Claude[\\\\/]+Claude\\.exe"],
  },
  {
    id: "oh-my-openagent",
    name: "Oh My OpenAgent",
    kind: "tui",
    supported: true,
    supportReason: "Primary framework: agents, subagents, threads, skills, hooks, MCP and state files map to Moore states.",
    debugCapabilities: ["agents", "subagents", "threads", "skills", "hooks", "mcp", "state-files", "session-tree"],
    aliases: ["oma", "omo", "omp", "oh-my-openagent"],
    commands: ["oma", "omo", "omp"],
    processNames: ["^(oma|omo|omp)(\\.exe)?$"],
  },
  {
    id: "oh-my-openagent-desktop",
    name: "Oh My OpenAgent Desktop",
    kind: "gui",
    supported: true,
    supportReason: "Oh My OpenAgent desktop shell; its threads and subagents are representable as Moore states.",
    debugCapabilities: ["agents", "subagents", "threads", "skills", "hooks", "mcp"],
    aliases: ["omo", "oh-my-openagent-desktop"],
    guiPaths: ["%LOCALAPPDATA%/Programs/omo/OmO.exe"],
    dirPatterns: ["^omo$"],
    processNames: ["^OmO(\\.exe)?$"],
    commandPatterns: ["Programs[\\\\/]+omo[\\\\/]+resources[\\\\/]+omo-runtime"],
  },
  {
    id: "oh-my-claudecode",
    name: "Oh My Claude Code",
    kind: "tui",
    supported: true,
    supportReason: "Primary framework: 30-subsystem OMC catalog, presets, hooks, agents and team state are bridged in the debugger.",
    debugCapabilities: ["agents", "skills", "hooks", "mcp", "state-files", "omc-catalog", "combos"],
    aliases: ["omc", "oh-my-claudecode"],
    commands: ["omc"],
    processNames: ["^omc(\\.exe)?$"],
  },
  {
    id: "oh-my-codex",
    name: "Oh My Codex",
    kind: "tui",
    supported: true,
    supportReason: "OMX team state, mailbox and task files are probed by the Moore debugger.",
    debugCapabilities: ["agents", "skills", "team-state", "mailbox", "state-files"],
    aliases: ["omx", "oh-my-codex"],
    commands: ["omx"],
    processNames: ["^omx(\\.exe)?$"],
  },
  {
    id: "codex-tui",
    name: "Codex (TUI)",
    kind: "tui",
    supported: true,
    supportReason: "Codex app-server, features, hooks and JSONL sessions are probed and breakpoint-translated by the debugger.",
    debugCapabilities: ["hooks", "app-server", "features", "jsonl-sessions", "breakpoints"],
    aliases: ["codex", "codex-cli"],
    commands: ["codex"],
    processNames: ["^codex(-cli)?(\\.exe)?$"],
    excludeCommandPatterns: ["[\\\\/]bin[\\\\/]codex(\\.exe)?$"],
  },
  {
    id: "codex-gui",
    name: "Codex (GUI)",
    kind: "gui",
    supported: true,
    supportReason: "Codex desktop uses the Codex app-server/session model bridged by the debugger.",
    debugCapabilities: ["app-server", "jsonl-sessions", "breakpoints"],
    aliases: ["codex"],
    guiPaths: [
      "%LOCALAPPDATA%/Programs/OpenAI/Codex/Codex.exe",
      "%LOCALAPPDATA%/Programs/Codex/Codex.exe",
      "%LOCALAPPDATA%/Programs/OpenAI Codex/Codex.exe",
    ],
    commandPatterns: ["Programs[\\\\/]+OpenAI[\\\\/]+Codex[\\\\/]+Codex(\\.exe)?", "Programs[\\\\/]+Codex[\\\\/]+Codex(\\.exe)?"],
  },
  {
    id: "antigravity-gui",
    name: "Antigravity (GUI)",
    kind: "gui",
    supported: true,
    supportReason: "Antigravity port adapter, CDP X-Ray and MCP app plugins target the IDE and its sidecar SDK.",
    debugCapabilities: ["cdp", "mcp", "mcp-apps", "ide", "sidecar-sdk", "hooks"],
    aliases: ["antigravity", "antigravity-ide", "agy"],
    guiPaths: [
      "%LOCALAPPDATA%/Programs/antigravity/Antigravity.exe",
      "%LOCALAPPDATA%/Programs/Antigravity IDE/Antigravity IDE.exe",
    ],
    dirPatterns: ["^antigravity$", "^Antigravity IDE$"],
    processNames: ["^Antigravity( IDE)?(\\.exe)?$"],
  },
  {
    id: "antigravity-tui",
    name: "Antigravity (TUI)",
    kind: "tui",
    supported: true,
    supportReason: "Antigravity CLI wrappers (agy, agy-term, agy-feed) use the same port adapter and hook bridge.",
    debugCapabilities: ["hooks", "port-adapter", "breakpoints"],
    aliases: ["agy", "agy-term", "agy-feed"],
    commands: ["agy", "agy-term", "agy-feed"],
    processNames: ["^agy(-term|-feed)?$"],
  },
  {
    id: "cursor",
    name: "Cursor",
    kind: "gui",
    supported: false,
    supportReason: "No Cursor adapter yet (no Moore hook or session bridge).",
    debugCapabilities: [],
    aliases: ["cursor", "cursor-agent"],
    commands: ["cursor", "cursor-agent"],
    guiPaths: ["%LOCALAPPDATA%/Programs/cursor/Cursor.exe", "%LOCALAPPDATA%/Programs/Cursor/Cursor.exe"],
    dirPatterns: ["^Cursor$", "^cursor$"],
    processNames: ["^cursor(-agent)?(\\.exe)?$"],
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    kind: "tui",
    supported: false,
    supportReason: "Detected Gemini CLI has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["gemini"],
    commands: ["gemini"],
    processNames: ["^gemini(\\.exe)?$"],
  },
  {
    id: "aider",
    name: "Aider",
    kind: "tui",
    supported: false,
    supportReason: "Aider is not mapped to a Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["aider"],
    commands: ["aider"],
    processNames: ["^aider(\\.exe)?$"],
  },
  {
    id: "goose",
    name: "Goose",
    kind: "tui",
    supported: false,
    supportReason: "Block's Goose is not mapped to a Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["goose"],
    commands: ["goose"],
    processNames: ["^goose(\\.exe)?$"],
  },
  {
    id: "cline",
    name: "Cline",
    kind: "tui",
    supported: false,
    supportReason: "Cline is not mapped to a Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["cline"],
    commands: ["cline"],
    processNames: ["^cline(\\.exe)?$"],
  },
  {
    id: "windsurf",
    name: "Windsurf",
    kind: "gui",
    supported: false,
    supportReason: "Windsurf is not mapped to a Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["windsurf", "codeium"],
    guiPaths: ["%LOCALAPPDATA%/Programs/Windsurf/Windsurf.exe"],
    dirPatterns: ["^Windsurf$"],
    processNames: ["^Windsurf(\\.exe)?$"],
  },
  {
    id: "copilot-cli",
    name: "GitHub Copilot CLI",
    kind: "tui",
    supported: false,
    supportReason: "GitHub Copilot CLI has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["copilot", "github-copilot"],
    commands: ["copilot", "gh-copilot"],
    processNames: ["^(copilot|gh-copilot)(\\.exe)?$"],
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    kind: "tui",
    supported: false,
    supportReason: "Qwen Code has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["qwen"],
    commands: ["qwen"],
    processNames: ["^qwen(\\.exe)?$"],
  },
  {
    id: "openhands",
    name: "OpenHands",
    kind: "engine",
    supported: false,
    supportReason: "OpenHands has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["openhands"],
    commands: ["openhands"],
    processNames: ["^openhands(\\.exe)?$"],
  },
  {
    id: "crush",
    name: "Crush",
    kind: "tui",
    supported: false,
    supportReason: "Charm Crush has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["crush"],
    commands: ["crush"],
    processNames: ["^crush(\\.exe)?$"],
  },
  {
    id: "amp",
    name: "Amp",
    kind: "tui",
    supported: false,
    supportReason: "Sourcegraph Amp has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["amp"],
    commands: ["amp"],
    processNames: ["^amp(\\.exe)?$"],
  },
  {
    id: "devin",
    name: "Devin",
    kind: "engine",
    supported: false,
    supportReason: "Devin has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["devin"],
    commands: ["devin"],
    processNames: ["^devin(\\.exe)?$"],
  },
  {
    id: "continue-cli",
    name: "Continue",
    kind: "tui",
    supported: false,
    supportReason: "Continue has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["continue", "cn"],
    commands: ["continue"],
    processNames: ["^continue(\\.exe)?$", "^cn(\\.exe)?$"],
  },
  {
    id: "kilo",
    name: "Kilo Code",
    kind: "tui",
    supported: false,
    supportReason: "Kilo Code has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["kilo", "kilocode"],
    commands: ["kilo", "kilocode"],
    processNames: ["^(kilo|kilocode)(\\.exe)?$"],
  },
  {
    id: "roo",
    name: "Roo Code",
    kind: "tui",
    supported: false,
    supportReason: "Roo Code has no Moore Automata adapter yet.",
    debugCapabilities: [],
    aliases: ["roo", "roocode"],
    commands: ["roo", "roocode"],
    processNames: ["^(roo|roocode)(\\.exe)?$"],
  },
];

const DYNAMIC_PROCESS_NAME =
  /^(opencode|claude|codex|antigravity|gemini|cursor|windsurf|aider|goose|cline|copilot|qwen|openhands|crush|devin|kilo|kilocode|roo|roocode|omo|oma|omp|omc|omx|agy|amp)([-_.].*)?$/i;

const DISCOVERY_TTL_MS = Number(process.env.MOORE_DISCOVERY_TTL_MS || 20_000);
const discoveryCache = new Map<string, { expiresAt: number; result: HarnessDiscoveryResult }>();
const inFlightDiscovery = new Map<string, Promise<HarnessDiscoveryResult>>();
const versionCache = new Map<string, { expiresAt: number; version: string | null }>();

let attached: AttachRecord | null = null;
let attachedLoadedFrom: string | null = null;

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function normalizePath(p: string): string {
  return resolve(p).replace(/\\/g, "/");
}

function testPatterns(patterns: string[] | undefined, value: string, caseInsensitive = true): boolean {
  if (!patterns || patterns.length === 0 || !value) return false;
  for (const pattern of patterns) {
    try {
      if (new RegExp(pattern, caseInsensitive ? "i" : "").test(value)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

function matchProcess(spec: CatalogEntry, name: string, commandLine?: string): boolean {
  const cmd = commandLine ?? "";
  if (testPatterns(spec.processNames, name, false)) {
    if (testPatterns(spec.excludeCommandPatterns, `${name} ${cmd}`)) return false;
    return true;
  }
  return testPatterns(spec.commandPatterns, `${name} ${cmd}`);
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export async function walkProgramDirs(root: string, depth = 2): Promise<{ dirs: string[]; files: string[] }> {
  const dirs: string[] = [];
  const files: string[] = [];
  if (!(await pathExists(root))) return { dirs, files };
  const stack: Array<{ dir: string; level: number }> = [{ dir: root, level: 0 }];
  while (stack.length > 0) {
    const next = stack.pop()!;
    let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>;
    try {
      entries = (await readdir(next.dir, { withFileTypes: true })) as unknown as typeof entries;
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(next.dir, entry.name);
      if (entry.isDirectory()) {
        if (next.level < depth) {
          dirs.push(full);
          stack.push({ dir: full, level: next.level + 1 });
        }
      } else if (entry.isFile() && next.level <= depth) {
        files.push(full);
      }
    }
  }
  return { dirs, files };
}

function expandEnvTemplate(value: string): string {
  let out = value;
  for (const [key, val] of Object.entries(process.env)) {
    if (val && out.includes(`%${key}%`)) out = out.split(`%${key}%`).join(val);
  }
  return out;
}

async function windowsPathCandidates(name: string, extraDirs: string[]): Promise<string[]> {
  const dirs = [...extraDirs, ...(process.env.PATH ?? "").split(delimiter).filter(Boolean)];
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat", ".ps1"] : [""];
  const found: string[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      const norm = normalizePath(candidate);
      if (seen.has(norm)) continue;
      seen.add(norm);
      try {
        if ((await stat(candidate)).isFile()) found.push(candidate);
      } catch {
        continue;
      }
    }
    if (found.length >= 3) break;
  }
  return found;
}

function homeDirs(): string[] {
  const home = homedir();
  return [join(home, ".local", "bin"), join(home, ".cargo", "bin"), join(home, ".bun", "bin")];
}

interface WindowsProcessRow {
  pid?: number;
  name?: string;
  cmd?: string;
  title?: string;
}

async function collectWindowsProcesses(): Promise<WindowsProcessRow[]> {
  if (process.platform !== "win32") return [];
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$titles = @{}",
    "Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { $titles[[int]$_.Id] = $_.MainWindowTitle }",
    "$namePat = 'opencode|claude|codex|antigravity|gemini|cursor|windsurf|aider|goose|cline|copilot|qwen|openhands|crush|devin|kilo|roocode|omo|oma|omp|omc|omx|agy|amp'",
    "$cmdPat = 'opencode(-cli)?(\\.exe)?\\s+serve|opencode-pty|omo-runtime'",
    "$seen = @{}",
    "$rows = @()",
    "Get-CimInstance Win32_Process | Where-Object { ($_.Name -match $namePat) -or ($_.CommandLine -and $_.CommandLine -match $cmdPat) } | ForEach-Object {",
    "  $n = [string]$_.Name",
    "  $c = ''; if ($_.CommandLine) { $c = [string]$_.CommandLine; if ($c.Length -gt 400) { $c = $c.Substring(0, 400) } }",
    "  $s = ($c -replace '\\s+', ' '); if ($s.Length -gt 80) { $s = $s.Substring(0, 80) }",
    "  $k = $n + '|' + $s",
    "  if ($seen.ContainsKey($k)) { return }",
    "  $seen[$k] = $true",
    "  $rows += [pscustomobject]@{ pid = [int]$_.ProcessId; name = $n; cmd = $c; title = [string]$titles[[int]$_.ProcessId] }",
    "}",
    "$rows | ConvertTo-Json -Depth 3 -Compress",
  ].join("; ");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const res = await runCommandBounded(
    ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    { timeoutMs: 12_000 },
  );
  if (!res.ok || !res.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(res.stdout.trim());
    if (Array.isArray(parsed)) return parsed as WindowsProcessRow[];
    if (parsed && typeof parsed === "object") return [parsed as WindowsProcessRow];
    return [];
  } catch {
    return [];
  }
}

interface WslSnapshot {
  distros: string[];
  bins: Record<string, string[]>;
  processes: Array<{ distro: string; pid?: number; name: string; commandLine?: string }>;
}

async function collectWsl(): Promise<WslSnapshot> {
  const snapshot: WslSnapshot = { distros: [], bins: {}, processes: [] };
  if (process.platform !== "win32") return snapshot;
  const list = await runCommandBounded(["wsl.exe", "-l", "-q"], { timeoutMs: 5000 });
  if (!list.ok) return snapshot;
  const distros = list.stdout
    .replace(/\0/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/docker-desktop/i.test(line));
  snapshot.distros = [...new Set(distros)].slice(0, 4);
  const probe = [
    'export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.bun/bin:$PATH"',
    'for b in claude claude-code codex opencode oma omo omp omc omx agy agy-term agy-feed gemini cursor cursor-agent aider goose cline copilot gh-copilot qwen openhands crush amp devin roo roocode kilo kilocode continue; do p=$(command -v "$b" 2>/dev/null) || continue; [ -n "$p" ] && echo "BIN $b $p"; done',
    "ps -eo pid=,comm=,args= 2>/dev/null | grep -i -E 'opencode|claude|codex|antigravity|gemini|cursor|windsurf|aider|goose|cline|copilot|qwen|openhands|crush|devin|kilo|roo|omo|oma|omc|omx|agy|omp' | grep -v -E 'grep|ps -eo|pinchtab|bash -lc' | head -40 | sed 's/^/PROC /'",
  ].join("\n");
  const encoded = Buffer.from(probe, "utf8").toString("base64");
  const distroResults = await Promise.all(
    snapshot.distros.map(async (distro) => ({
      distro,
      res: await runCommandBounded(
        ["wsl.exe", "-d", distro, "--", "bash", "-lc", `echo ${encoded} | base64 -d | bash`],
        { timeoutMs: 8000 },
      ),
    })),
  );
  for (const { distro, res } of distroResults) {
    if (!res.stdout) continue;
    for (const raw of res.stdout.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith("BIN ")) {
        const [, name, ...rest] = line.split(/\s+/);
        const binPath = rest.join(" ");
        if (!name || !binPath) continue;
        if (!binPath.startsWith("/")) continue;
        snapshot.bins[name] = [...(snapshot.bins[name] ?? []), `${distro}:${binPath}`];
      } else if (line.startsWith("PROC ")) {
        const parts = line.slice(5).trim().split(/\s+/);
        const pid = Number(parts[0]);
        const name = parts[1] ?? "";
        const commandLine = parts.slice(2).join(" ");
        if (!name) continue;
        snapshot.processes.push({
          distro,
          pid: Number.isFinite(pid) ? pid : undefined,
          name,
          commandLine,
        });
      }
    }
  }
  return snapshot;
}

interface DockerSnapshot {
  available: boolean;
  containers: Array<{ name: string; image: string; status: string; command?: string; processes: string[] }>;
  images: string[];
}

async function collectDocker(deep = false): Promise<DockerSnapshot> {
  const snapshot: DockerSnapshot = { available: false, containers: [], images: [] };
  const ps = await runCommandBounded(["docker", "ps", "--no-trunc", "--format", "{{json .}}"], { timeoutMs: 5000 });
  if (!ps.ok) return snapshot;
  snapshot.available = true;
  for (const raw of ps.stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    try {
      const obj = JSON.parse(line) as Record<string, string>;
      snapshot.containers.push({
        name: obj.Names ?? obj.Name ?? obj.ID ?? "container",
        image: obj.Image ?? "",
        status: obj.Status ?? obj.State ?? "",
        command: obj.Command,
        processes: [],
      });
    } catch {
      continue;
    }
  }
  const images = await runCommandBounded(["docker", "images", "--format", "{{.Repository}}:{{.Tag}}"], {
    timeoutMs: 5000,
  });
  if (images.ok) {
    snapshot.images = images.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  if (deep && snapshot.containers.length > 0) {
    await Promise.all(
      snapshot.containers.slice(0, 12).map(async (container) => {
        const top = await runCommandBounded(["docker", "top", container.name, "-eo", "pid,comm,args"], {
          timeoutMs: 2000,
        });
        if (!top.ok || !top.stdout) return;
        for (const line of top.stdout.split(/\r?\n/).slice(1)) {
          const trimmed = line.trim();
          if (trimmed) container.processes.push(trimmed);
        }
      }),
    );
  }
  return snapshot;
}

function parseVersion(stdout: string): string | null {
  const text = stdout.trim();
  if (!text) return null;
  const match = text.match(/\b(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)\b/);
  if (match) return match[1];
  const firstLine = text.split(/\r?\n/)[0]?.trim();
  return firstLine ? firstLine.slice(0, 60) : null;
}

async function probeVersion(id: string, executable: string, args: string[]): Promise<string | null> {
  const key = `${id}:${executable}`;
  const cached = versionCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.version;
  const res = await runCommandBounded([executable, ...args], { timeoutMs: 1800 });
  const version = res.ok ? parseVersion(res.stdout) : null;
  versionCache.set(key, { expiresAt: Date.now() + 10 * 60_000, version });
  return version;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function isHelperProcessName(name: string): boolean {
  return /^(omo-(server|contained-write|resource-monitor)|opencode-pty|opencode-cli|opencode|claude|codex|antigravity|chrome-native-host|bun|cmd|python|node|powershell|serena)$/i.test(
    name.replace(/\.(exe|cmd|bat|ps1)$/i, ""),
  );
}

export async function discoverHarnesses(options: { refresh?: boolean; includeVersions?: boolean; deep?: boolean } = {}): Promise<HarnessDiscoveryResult> {
  const includeVersions = options.includeVersions !== false;
  const deep = options.deep === true;
  const cacheKey = `${deep ? "deep" : "std"}:${includeVersions ? "v" : "nov"}`;
  if (options.refresh) {
    discoveryCache.delete(cacheKey);
  } else {
    const cached = discoveryCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.result, cached: true };
    }
  }
  const existingFlight = inFlightDiscovery.get(cacheKey);
  if (existingFlight) {
    return existingFlight;
  }
  const runPromise = runDiscoverHarnesses(options, cacheKey, deep).finally(() => {
    if (inFlightDiscovery.get(cacheKey) === runPromise) {
      inFlightDiscovery.delete(cacheKey);
    }
  });
  inFlightDiscovery.set(cacheKey, runPromise);
  return runPromise;
}

async function runDiscoverHarnesses(
  options: { refresh?: boolean; includeVersions?: boolean; deep?: boolean },
  cacheKey: string,
  deep: boolean,
): Promise<HarnessDiscoveryResult> {
  const started = performance.now();
  const warnings: string[] = [];

  const extraBinDirs = homeDirs();
  const candidateRoots = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs") : null,
    process.env.LOCALAPPDATA ?? null,
    process.env.PROGRAMFILES ?? null,
    process.env["PROGRAMFILES(X86)"] ?? null,
  ].filter((value): value is string => Boolean(value));
  const rootExists = await Promise.all(candidateRoots.map((root) => pathExists(root)));
  const programRoots = candidateRoots.filter((_, idx) => rootExists[idx]);

  const [winProcesses, wsl, docker, walkedRoots] = await Promise.all([
    collectWindowsProcesses().catch((err) => {
      warnings.push(`windows process scan failed: ${String(err)}`);
      return [] as WindowsProcessRow[];
    }),
    collectWsl().catch((err) => {
      warnings.push(`wsl scan failed: ${String(err)}`);
      return { distros: [], bins: {}, processes: [] } as WslSnapshot;
    }),
    collectDocker(deep).catch((err) => {
      warnings.push(`docker scan failed: ${String(err)}`);
      return { available: false, containers: [], images: [] } as DockerSnapshot;
    }),
    Promise.all(programRoots.map((root) => walkProgramDirs(root, 2).then((walked) => ({ root, walked })))),
  ]);

  if (!wsl.distros.length) warnings.push("No running WSL distros were reported.");
  if (!docker.available) warnings.push("Docker CLI did not answer; Docker discovery skipped.");

  const installDirs: string[] = [];
  for (const { root, walked } of walkedRoots) {
    installDirs.push(...walked.dirs, root);
  }

  const entries = new Map<string, DetectedHarness>();
  const touch = (spec: CatalogEntry): DetectedHarness => {
    let entry = entries.get(spec.id);
    if (!entry) {
      entry = {
        id: spec.id,
        name: spec.name,
        kind: spec.kind,
        supported: spec.supported,
        supportReason: spec.supportReason,
        debugCapabilities: [...spec.debugCapabilities],
        installed: false,
        running: false,
        version: null,
        surfaces: [],
        executables: [],
        installPaths: [],
        processes: [],
        containers: [],
        wslDistros: [],
        aliases: [...(spec.aliases ?? [])],
      };
      entries.set(spec.id, entry);
    }
    return entry;
  };
  const addSurface = (entry: DetectedHarness, surface: DiscoverySurface) => {
    if (!entry.surfaces.includes(surface)) entry.surfaces.push(surface);
  };
  const addUnique = (list: string[], value: string, max = 8) => {
    if (!value || list.includes(value) || list.length >= max) return;
    list.push(value);
  };
  const addProcess = (entry: DetectedHarness, info: HarnessProcessInfo) => {
    if (entry.processes.length >= 6) return;
    const key = `${info.surface}:${info.name}:${info.pid ?? ""}:${info.container ?? ""}`;
    if (entry.processes.some((p) => `${p.surface}:${p.name}:${p.pid ?? ""}:${p.container ?? ""}` === key)) return;
    entry.processes.push(info);
  };

  for (const spec of HARNESS_CATALOG) {
    const entry = touch(spec);

    for (const command of spec.commands ?? []) {
      for (const binPath of await windowsPathCandidates(command, extraBinDirs)) {
        entry.installed = true;
        addUnique(entry.executables, normalizePath(binPath));
        addSurface(entry, "path");
      }
    }

    for (const template of spec.guiPaths ?? []) {
      const candidate = expandEnvTemplate(template);
      if (await pathExists(candidate)) {
        entry.installed = true;
        addUnique(entry.installPaths, normalizePath(candidate));
        addSurface(entry, "windows");
      }
    }
    for (const pattern of spec.dirPatterns ?? []) {
      let re: RegExp;
      try {
        re = new RegExp(pattern, "i");
      } catch {
        continue;
      }
      for (const dir of installDirs) {
        if (re.test(basename(dir))) {
          entry.installed = true;
          addUnique(entry.installPaths, normalizePath(dir));
          addSurface(entry, "windows");
        }
      }
    }

    for (const proc of winProcesses) {
      const name = String(proc.name ?? "");
      const cmd = String(proc.cmd ?? "");
      if (!matchProcess(spec, name, cmd)) continue;
      entry.installed = true;
      entry.running = true;
      addSurface(entry, "windows");
      addProcess(entry, {
        surface: "windows",
        name,
        pid: proc.pid,
        commandLine: cmd || undefined,
        windowTitle: proc.title || undefined,
      });
    }

    for (const command of spec.commands ?? []) {
      for (const bin of wsl.bins[command] ?? []) {
        entry.installed = true;
        addSurface(entry, "wsl");
        addUnique(entry.executables, `wsl://${bin}`);
        addUnique(entry.wslDistros, bin.split(":")[0]);
      }
    }
    for (const proc of wsl.processes) {
      if (!matchProcess(spec, proc.name, proc.commandLine)) continue;
      entry.installed = true;
      entry.running = true;
      addSurface(entry, "wsl");
      addUnique(entry.wslDistros, proc.distro);
      addProcess(entry, {
        surface: "wsl",
        name: proc.name,
        pid: proc.pid,
        commandLine: proc.commandLine,
        distro: proc.distro,
      });
    }

    for (const container of docker.containers) {
      const haystacks = [container.name, container.image, container.command ?? "", ...container.processes];
      if (!haystacks.some((hay) => testPatterns(spec.containerPatterns, hay))) continue;
      entry.installed = true;
      entry.running = true;
      addSurface(entry, "docker");
      if (entry.containers.length < 6) {
        entry.containers.push({
          name: container.name,
          image: container.image,
          status: container.status,
          command: container.command,
          processes: container.processes.slice(0, 6),
        });
      }
    }
    for (const image of docker.images) {
      if (!testPatterns(spec.imagePatterns, image)) continue;
      entry.installed = true;
      addSurface(entry, "docker");
      addUnique(entry.installPaths, `docker-image://${image}`);
    }
  }

  const dynamicHits = new Map<string, { name: string; kind: HarnessKind; processes: HarnessProcessInfo[] }>();
  const maybeDynamic = (
    surface: DiscoverySurface,
    name: string,
    commandLine: string | undefined,
    pid: number | undefined,
    windowTitle: string | undefined,
    distro: string | undefined,
    container: string | undefined,
  ) => {
    const base = name.replace(/\.(exe|cmd|bat|ps1)$/i, "");
    if (!DYNAMIC_PROCESS_NAME.test(base)) return;
    if (isHelperProcessName(base)) return;
    if (HARNESS_CATALOG.some((spec) => matchProcess(spec, name, commandLine))) return;
    if (base.toLowerCase().startsWith("omo-")) return;
    const id = `detected-${slug(base)}`;
    let hit = dynamicHits.get(id);
    if (!hit) {
      hit = {
        name: `${base} (unsupported)`,
        kind: windowTitle ? "gui" : container ? "engine" : "tui",
        processes: [],
      };
      dynamicHits.set(id, hit);
    }
    if (hit.processes.length < 4) {
      hit.processes.push({ surface, name, pid, commandLine, windowTitle, distro, container });
    }
  };
  for (const proc of winProcesses) {
    maybeDynamic("windows", String(proc.name ?? ""), String(proc.cmd ?? ""), proc.pid, proc.title, undefined, undefined);
  }
  for (const proc of wsl.processes) {
    maybeDynamic("wsl", proc.name, proc.commandLine, proc.pid, undefined, proc.distro, undefined);
  }
  for (const container of docker.containers) {
    for (const procLine of container.processes) {
      const parts = procLine.trim().split(/\s+/);
      const comm = parts[1] ?? "";
      const args = parts.slice(2).join(" ");
      maybeDynamic("docker", comm, `${comm} ${args}`, undefined, undefined, undefined, container.name);
    }
  }
  for (const [id, hit] of dynamicHits) {
    if (entries.has(id)) continue;
    entries.set(id, {
      id,
      name: hit.name,
      kind: hit.kind,
      supported: false,
      supportReason: "Detected agentic harness is not yet mapped to a Moore Automata adapter.",
      debugCapabilities: [],
      installed: true,
      running: hit.processes.length > 0,
      version: null,
      surfaces: [...new Set(hit.processes.map((p) => p.surface))],
      executables: [],
      installPaths: [],
      processes: hit.processes,
      containers: [],
      wslDistros: [],
      aliases: [],
      dynamic: true,
    });
  }

  const list = [...entries.values()].filter((entry) => entry.installed || entry.running);

  if (options.includeVersions !== false) {
    await Promise.all(
      list
        .filter((entry) => entry.installed)
        .map(async (entry) => {
          const spec = HARNESS_CATALOG.find((candidate) => candidate.id === entry.id);
          if (!spec) return;
          const executable = entry.executables.find((p) => !p.startsWith("wsl://") && !p.startsWith("docker-image://"));
          if (!executable) return;
          entry.version = await probeVersion(entry.id, executable, spec.versionArgs ?? ["--version"]);
        }),
    );
  }

  list.sort((a, b) => {
    if (a.supported !== b.supported) return a.supported ? -1 : 1;
    if (a.running !== b.running) return a.running ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const supported = list.filter((entry) => entry.supported).length;
  const running = list.filter((entry) => entry.running).length;
  const installed = list.filter((entry) => entry.installed).length;

  const result: HarnessDiscoveryResult = {
    ok: true,
    discoveredAt: new Date().toISOString(),
    durationMs: roundMs(performance.now() - started),
    cached: false,
    summary: {
      total: list.length,
      supported,
      unsupported: list.length - supported,
      running,
      installed,
    },
    harnesses: list,
    sources: {
      windowsProcesses: winProcesses.length,
      windowsInstallDirs: installDirs.length,
      wslDistros: wsl.distros,
      wslProcesses: wsl.processes.length,
      dockerContainers: docker.containers.length,
      dockerImages: docker.images.length,
      dockerAvailable: docker.available,
    },
    warnings,
  };

  discoveryCache.set(cacheKey, { expiresAt: Date.now() + DISCOVERY_TTL_MS, result });
  return result;
}

export function clearDiscoveryCache(): void {
  discoveryCache.clear();
}

function attachFilePath(dataDir: string): string {
  return join(dataDir, "attached-harness.json");
}

export async function loadAttachedHarness(dataDir: string): Promise<AttachRecord | null> {
  const file = attachFilePath(dataDir);
  if (attachedLoadedFrom !== file) {
    attachedLoadedFrom = file;
    attached = null;
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(await Bun.file(file).text()) as AttachRecord;
        if (parsed && typeof parsed.harnessId === "string") attached = parsed;
      } catch {
        attached = null;
      }
    }
  }
  return attached;
}

export async function attachHarness(
  dataDir: string,
  input: { harnessId: string; surface?: DiscoverySurface; note?: string },
): Promise<{ ok: boolean; error?: string; reason?: "not_found" | "unsupported"; attached?: AttachRecord }> {
  const catalogEntry = HARNESS_CATALOG.find((entry) => entry.id === input.harnessId);
  if (catalogEntry && !catalogEntry.supported) {
    return {
      ok: false,
      reason: "unsupported",
      error: `Harness "${catalogEntry.id}" is unsupported: ${catalogEntry.supportReason}`,
    };
  }
  const discovery = await discoverHarnesses({ includeVersions: false });
  const found = discovery.harnesses.find((entry) => entry.id === input.harnessId);
  if (!found) {
    return { ok: false, reason: "not_found", error: `Unknown or undetected harness: ${input.harnessId}` };
  }
  if (!found.supported) {
    return {
      ok: false,
      reason: "unsupported",
      error: `Harness "${found.id}" is unsupported: ${found.supportReason}`,
    };
  }
  const record: AttachRecord = {
    harnessId: found.id,
    name: found.name,
    kind: found.kind,
    supported: found.supported,
    attachedAt: new Date().toISOString(),
    surface: input.surface ?? found.surfaces[0],
    note: input.note,
  };
  attached = record;
  attachedLoadedFrom = attachFilePath(dataDir);
  await Bun.write(attachFilePath(dataDir), JSON.stringify(record, null, 2));
  return { ok: true, attached: record };
}

export async function detachHarness(dataDir: string): Promise<void> {
  attached = null;
  attachedLoadedFrom = attachFilePath(dataDir);
  const file = attachFilePath(dataDir);
  if (existsSync(file)) {
    try {
      await Bun.file(file).delete();
    } catch {
      return;
    }
  }
}

export function getAttachedHarnessSync(): AttachRecord | null {
  return attached;
}
