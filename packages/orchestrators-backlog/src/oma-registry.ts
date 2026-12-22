import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertContainedPath, redactSecrets, sha256Hex, toFileUri } from "./security.ts";
import type { OmaAgentEntry, OmaAgentSource, ProofWarning } from "./types.ts";

const DEFAULT_MAX_AGENT_FILE_BYTES = 256 * 1024;

export interface OmaRegistryOptions {
  readonly omaAgentsRoot?: string;
  /** OpenCode host agents root (`~/.config/opencode/agents`), scanned as host OMA definitions when provided. */
  readonly opencodeAgentsRoot?: string;
  readonly workspaceAgentsRoot?: string;
  readonly workspacePluginsRoot?: string;
  readonly allowedRoots?: readonly string[];
  readonly maxFileBytes?: number;
  readonly onWarning?: (warning: ProofWarning) => void;
}

export function getDefaultOmaAgentsRoot(): string {
  return path.join(os.homedir(), ".gemini", "config", "plugins", "oma", "agents");
}

function stripOptionalQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseAgentFrontmatter(
  markdown: string,
  fallbackName: string,
): { readonly name: string; readonly description: string } {
  const normalized = markdown.replace(/^\uFEFF/, "");
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { name: fallbackName, description: "" };
  }

  let name = fallbackName;
  const descriptionParts: string[] = [];
  let inDescription = false;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "---") {
      break;
    }
    if (inDescription) {
      if (/^[ \t]+\S/.test(line)) {
        descriptionParts.push(line.trim());
        continue;
      }
      inDescription = false;
    }

    const nameMatch = /^name:\s*(.+)$/.exec(line);
    if (nameMatch?.[1] !== undefined) {
      const parsed = stripOptionalQuotes(nameMatch[1]);
      if (parsed.length > 0) {
        name = parsed;
      }
      continue;
    }

    const descMatch = /^description:\s*(.*)$/.exec(line);
    if (descMatch?.[1] !== undefined) {
      const parsed = stripOptionalQuotes(descMatch[1]);
      if (parsed.length > 0 && parsed !== ">" && parsed !== "|") {
        descriptionParts.push(parsed);
      }
      inDescription = true;
    }
  }

  return {
    name,
    description: redactSecrets(descriptionParts.join(" ").trim()),
  };
}

function readAgentEntry(
  candidatePath: string,
  allowedRoots: readonly string[],
  source: OmaAgentSource,
  maxFileBytes: number,
  onWarning?: (warning: ProofWarning) => void,
): OmaAgentEntry | null {
  let canonicalPath: string;
  try {
    canonicalPath = assertContainedPath(candidatePath, allowedRoots);
  } catch (error) {
    onWarning?.({
      code: "AGENT_DEF_CONTAINMENT_REJECTED",
      message: error instanceof Error ? error.message : String(error),
      transcriptPath: candidatePath,
    });
    return null;
  }

  let fd: number | undefined;
  try {
    fd = fs.openSync(canonicalPath, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      return null;
    }
    if (stat.size > maxFileBytes) {
      onWarning?.({
        code: "AGENT_DEF_TOO_LARGE",
        message: `Skipped agent definition exceeding ${maxFileBytes} bytes (${stat.size} bytes)`,
        transcriptPath: canonicalPath,
      });
      return null;
    }
    const buf = Buffer.alloc(stat.size);
    let totalRead = 0;
    while (totalRead < stat.size) {
      const bytesRead = fs.readSync(fd, buf, totalRead, stat.size - totalRead, totalRead);
      if (bytesRead === 0) {
        break;
      }
      totalRead += bytesRead;
    }
    const contentBuf = totalRead === buf.length ? buf : buf.subarray(0, totalRead);
    const markdown = contentBuf.toString("utf8");
    const fallbackName = path.basename(canonicalPath, ".md");
    const parsed = parseAgentFrontmatter(markdown, fallbackName);
    return {
      name: parsed.name,
      description: parsed.description,
      source,
      filePath: canonicalPath,
      fileUri: toFileUri(canonicalPath),
      sha256FileHash: sha256Hex(contentBuf),
    };
  } catch (error) {
    onWarning?.({
      code: "AGENT_DEF_READ_FAILED",
      message: error instanceof Error ? error.message : String(error),
      transcriptPath: canonicalPath,
    });
    return null;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

function scanAgentsDirectory(
  dirPath: string,
  allowedRoots: readonly string[],
  source: OmaAgentSource,
  maxFileBytes: number,
  registry: Map<string, OmaAgentEntry>,
  onWarning?: (warning: ProofWarning) => void,
): void {
  if (!fs.existsSync(dirPath)) {
    return;
  }

  let canonicalDir: string;
  try {
    canonicalDir = assertContainedPath(dirPath, allowedRoots);
  } catch (error) {
    onWarning?.({
      code: "AGENT_DIR_CONTAINMENT_REJECTED",
      message: error instanceof Error ? error.message : String(error),
      transcriptPath: dirPath,
    });
    return;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(canonicalDir, { withFileTypes: true });
  } catch {
    return;
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.name.toLowerCase().endsWith(".md") || entry.isDirectory()) {
      continue;
    }
    const candidatePath = path.join(canonicalDir, entry.name);
    const loaded = readAgentEntry(candidatePath, allowedRoots, source, maxFileBytes, onWarning);
    if (loaded === null) {
      continue;
    }
    // Host OMA definitions always win so workspace/plugin entries cannot shadow them.
    if (!registry.has(loaded.name)) {
      registry.set(loaded.name, loaded);
    }
  }
}

function scanWorkspacePluginsDirectory(
  pluginsRoot: string,
  allowedRoots: readonly string[],
  maxFileBytes: number,
  registry: Map<string, OmaAgentEntry>,
  onWarning?: (warning: ProofWarning) => void,
): void {
  if (!fs.existsSync(pluginsRoot)) {
    return;
  }

  let canonicalPluginsRoot: string;
  try {
    canonicalPluginsRoot = assertContainedPath(pluginsRoot, allowedRoots);
  } catch (error) {
    onWarning?.({
      code: "PLUGIN_DIR_CONTAINMENT_REJECTED",
      message: error instanceof Error ? error.message : String(error),
      transcriptPath: pluginsRoot,
    });
    return;
  }

  let pluginEntries: fs.Dirent[];
  try {
    pluginEntries = fs.readdirSync(canonicalPluginsRoot, { withFileTypes: true });
  } catch {
    return;
  }

  pluginEntries.sort((a, b) => a.name.localeCompare(b.name));
  for (const pluginEntry of pluginEntries) {
    if (!pluginEntry.isDirectory() && !pluginEntry.isSymbolicLink()) {
      continue;
    }
    const pluginAgentsDir = path.join(canonicalPluginsRoot, pluginEntry.name, "agents");
    scanAgentsDirectory(pluginAgentsDir, allowedRoots, "workspace-plugin", maxFileBytes, registry, onWarning);
  }
}

export function loadOmaRegistry(options: OmaRegistryOptions = {}): Map<string, OmaAgentEntry> {
  const omaAgentsRoot = options.omaAgentsRoot ?? getDefaultOmaAgentsRoot();
  const workspaceAgentsRoot = options.workspaceAgentsRoot;
  const derivedPluginsRoot =
    options.workspacePluginsRoot ??
    (workspaceAgentsRoot !== undefined &&
    path.basename(workspaceAgentsRoot) === "agents" &&
    path.basename(path.dirname(workspaceAgentsRoot)) === ".agents"
      ? path.join(path.dirname(workspaceAgentsRoot), "plugins")
      : undefined);

  const defaultRoots: string[] = [omaAgentsRoot];
  if (options.opencodeAgentsRoot !== undefined) {
    defaultRoots.push(options.opencodeAgentsRoot);
  }
  if (workspaceAgentsRoot !== undefined) {
    defaultRoots.push(workspaceAgentsRoot);
  }
  if (derivedPluginsRoot !== undefined) {
    defaultRoots.push(derivedPluginsRoot);
  }
  const allowedRoots = options.allowedRoots ?? defaultRoots;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_AGENT_FILE_BYTES;
  const registry = new Map<string, OmaAgentEntry>();

  scanAgentsDirectory(omaAgentsRoot, allowedRoots, "oma-host", maxFileBytes, registry, options.onWarning);
  if (options.opencodeAgentsRoot !== undefined) {
    scanAgentsDirectory(options.opencodeAgentsRoot, allowedRoots, "oma-host", maxFileBytes, registry, options.onWarning);
  }
  if (workspaceAgentsRoot !== undefined) {
    scanAgentsDirectory(workspaceAgentsRoot, allowedRoots, "workspace", maxFileBytes, registry, options.onWarning);
  }
  if (derivedPluginsRoot !== undefined) {
    scanWorkspacePluginsDirectory(derivedPluginsRoot, allowedRoots, maxFileBytes, registry, options.onWarning);
  }

  return registry;
}
