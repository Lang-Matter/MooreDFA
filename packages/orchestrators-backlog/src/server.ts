process.env.DO_NOT_TRACK = "1";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { BacklogStore, getDefaultDataDir } from "./backlog-store.ts";
import {
  getAgentProof,
  getDefaultBrainRoot,
  listAvailableSessions,
  loadSessionTree,
  serializeSessionTree,
} from "./proof-reader.ts";
import { getDefaultOpencodeDataDir, resolveSessionSource } from "./opencode-reader.ts";
import { PANEL_DISCOVERY_FILENAME, startPanelServer, type PanelServerHandle } from "./panel-server.ts";
import { resolveRecipient } from "./recipient-resolver.ts";
import {
  DEFAULT_REVIEW_POLICY,
  formatSpawnPolicyCharter,
  REVIEW_POLICY_PRESETS,
  ReviewSettingsStore,
  summarizeEffectivePolicy,
} from "./review-settings-store.ts";
import {
  assertContainedPath,
  isValidIsoTimestamp,
  isValidSessionId,
  isValidUuid,
  redactSecrets,
  SecurityError,
  SESSION_ID_REGEX_SOURCE,
} from "./security.ts";
import { buildStallRecoveryPlan, detectStalledAgents, STALL_TAXONOMY } from "./stall-detector.ts";
import { HARNESS_KIND_VALUES, ThreadStore } from "./thread-store.ts";
import { buildThreadMemberMetadata, buildThreadViews, type ThreadSessionSource } from "./thread-view.ts";
import type {
  BacklogFilter,
  BacklogItem,
  BacklogUpsertInput,
  HarnessKind,
  MetaThread,
  ProofReaderOptions,
  ReviewPipelinePreset,
  ReviewPolicyPatch,
  ReviewScopeType,
  ReviewSummaryBadge,
  ServerSurface,
  SessionSource,
  SessionSummary,
  StallThresholds,
  ThreadFilter,
  ThreadMemberMetadata,
  ThreadView,
} from "./types.ts";

export const APP_URI = "ui://orchestrator-backlog/app.html";
export const SERVER_NAME = "orchestrator-backlog";
export const SERVER_VERSION = "1.0.0";
const MAX_APP_HTML_BYTES = 10 * 1024 * 1024;
const MAX_INITIAL_BACKLOG_ITEMS = 100;
const MAX_STRUCTURED_RESULT_BYTES = 900 * 1024; // safely below Antigravity's 1 MiB trajectory step cap

export const PANEL_VIEWS = ["agents", "backlog", "threads", "review-policy", "stalled"] as const;
export type PanelView = (typeof PANEL_VIEWS)[number];
export const PANEL_DEFAULT_TABS = ["orchestrators", ...PANEL_VIEWS] as const;
export type PanelDefaultTab = (typeof PANEL_DEFAULT_TABS)[number];

/** Legacy `defaultTab: "orchestrators"` maps to the `agents` view; every other tab name is its own view. */
export function viewForDefaultTab(tab: PanelDefaultTab): PanelView {
  return tab === "orchestrators" ? "agents" : tab;
}

/** Inverse of viewForDefaultTab, used to keep the back-compat `defaultTab` field populated. */
export function defaultTabForView(view: PanelView): PanelDefaultTab {
  return view === "agents" ? "orchestrators" : view;
}

export interface AuxPaneEntrypoint {
  readonly toolName: string;
  readonly title: string;
  readonly view: PanelView;
  readonly acceptsScopeId: boolean;
  readonly description: string;
}

/** Side pane "+" menu entries (com.google.antigravity/ui aux_pane). Launched by the host with `{}`. */
export const AUX_PANE_ENTRYPOINTS: readonly AuxPaneEntrypoint[] = [
  {
    toolName: "open_agents_panel",
    title: "Agents",
    view: "agents",
    acceptsScopeId: false,
    description:
      "Open the Agents view in the side pane: root/sub-orchestrators with OMA-typed subagents nested underneath, live status, and proof drawers.",
  },
  {
    toolName: "open_backlog_panel",
    title: "Backlog",
    view: "backlog",
    acceptsScopeId: false,
    description:
      "Open the Backlog view in the side pane: durable offline prompts and notes with existing-target or spawn-new-orchestrator dispatch.",
  },
  {
    toolName: "open_review_policy_panel",
    title: "Review Policy",
    view: "review-policy",
    acceptsScopeId: true,
    description:
      "Open the Review Policy view in the side pane (Unified Inspector, Policy tab) for hierarchical Ralph Loop, QA Pipeline, Gate, and Spawn & Handoff policy. Optional scopeId (session/orchestrator/subagent UUID) focuses that scope and is echoed as focusScopeId.",
  },
  {
    toolName: "open_stalled_agents_panel",
    title: "Stalled Agents",
    view: "stalled",
    acceptsScopeId: false,
    description:
      "Open the Stalled Agents view in the side pane: the 12-mode offline stall summary with auto-recoverable stalls and human-gate escalations.",
  },
  {
    toolName: "open_threads_panel",
    title: "Threads",
    view: "threads",
    acceptsScopeId: false,
    description:
      "Open the Threads view in the side pane: Threads (linked_projects) grouping Depth-0 Orchestrator Sessions with session-orchestrator metadata and member management.",
  },
];

const CURRENT_FILE = fileURLToPath(import.meta.url);
const CURRENT_DIR = path.dirname(CURRENT_FILE);
const SESSION_ID_SCHEMA = z
  .string()
  .regex(new RegExp(`^${SESSION_ID_REGEX_SOURCE}$`), "Expected UUID or OpenCode session ID (ses_...) format");
const THREAD_ID_SCHEMA = z
  .string()
  .regex(
    /^thread_(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/,
    "Expected thread_<uuid> or thread_<slug> format",
  );
const HARNESS_KIND_SCHEMA = z.enum(HARNESS_KIND_VALUES as [HarnessKind, ...HarnessKind[]]);

export interface PanelToolInfo {
  readonly bootstrapUrl: string;
  readonly url: string;
  readonly token: string;
}

export interface ServerOptions {
  readonly dataDir?: string;
  readonly brainRoot?: string;
  readonly opencodeDbPath?: string;
  readonly sessionSource?: SessionSource;
  readonly surface?: ServerSurface;
  readonly omaAgentsRoot?: string;
  readonly workspaceAgentsRoot?: string;
  readonly workspacePluginsRoot?: string;
  readonly teamsRoot?: string;
  readonly appHtmlPath?: string;
  readonly allowedRoots?: readonly string[];
  readonly getPanelInfo?: () => PanelToolInfo | undefined;
}

interface ParsedCliArgs {
  readonly dataDir?: string;
  readonly brainRoot?: string;
  readonly opencodeDbPath?: string;
  readonly source?: SessionSource;
  readonly surface?: ServerSurface;
  readonly panelHost?: string;
  readonly panelPort?: number;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let dataDir: string | undefined;
  let brainRoot: string | undefined;
  let opencodeDbPath: string | undefined;
  let source: SessionSource | undefined;
  let surface: ServerSurface | undefined;
  let panelHost: string | undefined;
  let panelPort: number | undefined;

  const takeValue = (arg: string, name: string, inline: boolean): string | undefined => {
    if (inline) return arg.slice(name.length + 1).trim();
    return undefined;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const next = (): string => {
      i++;
      return (argv[i] ?? "").trim();
    };
    if (arg.startsWith("--data_dir=")) {
      dataDir = takeValue(arg, "--data_dir", true);
    } else if (arg === "--data_dir") {
      dataDir = next();
    } else if (arg.startsWith("--brain_dir=")) {
      brainRoot = takeValue(arg, "--brain_dir", true);
    } else if (arg === "--brain_dir") {
      brainRoot = next();
    } else if (arg.startsWith("--opencode_db=")) {
      opencodeDbPath = takeValue(arg, "--opencode_db", true);
    } else if (arg === "--opencode_db") {
      opencodeDbPath = next();
    } else if (arg.startsWith("--source=")) {
      const raw = takeValue(arg, "--source", true)?.toLowerCase();
      if (raw === "antigravity" || raw === "opencode" || raw === "auto") {
        source = raw;
      } else if (raw) {
        throw new Error(`Invalid --source value: ${raw} (expected antigravity|opencode|auto)`);
      }
    } else if (arg === "--source") {
      const raw = next().toLowerCase();
      if (raw === "antigravity" || raw === "opencode" || raw === "auto") {
        source = raw;
      } else {
        throw new Error(`Invalid --source value: ${raw} (expected antigravity|opencode|auto)`);
      }
    } else if (arg.startsWith("--surface=")) {
      const raw = takeValue(arg, "--surface", true)?.toLowerCase();
      if (raw === "antigravity" || raw === "opencode") {
        surface = raw;
      } else if (raw) {
        throw new Error(`Invalid --surface value: ${raw} (expected antigravity|opencode)`);
      }
    } else if (arg === "--surface") {
      const raw = next().toLowerCase();
      if (raw === "antigravity" || raw === "opencode") {
        surface = raw;
      } else {
        throw new Error(`Invalid --surface value: ${raw} (expected antigravity|opencode)`);
      }
    } else if (arg.startsWith("--panel_host=")) {
      panelHost = takeValue(arg, "--panel_host", true);
    } else if (arg === "--panel_host") {
      panelHost = next();
    } else if (arg.startsWith("--panel_port=") || arg === "--panel_port") {
      const raw = arg.startsWith("--panel_port=") ? takeValue(arg, "--panel_port", true) : next();
      const parsed = Number.parseInt(raw ?? "", 10);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 65535) {
        panelPort = parsed;
      }
    }
  }
  return {
    ...(dataDir ? { dataDir } : {}),
    ...(brainRoot ? { brainRoot } : {}),
    ...(opencodeDbPath ? { opencodeDbPath } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(surface !== undefined ? { surface } : {}),
    ...(panelHost ? { panelHost } : {}),
    ...(panelPort !== undefined ? { panelPort } : {}),
  };
}

function resolvePluginRoot(): string {
  const parent = path.resolve(CURRENT_DIR, "..");
  if (fs.existsSync(path.join(CURRENT_DIR, "app.html")) && path.basename(CURRENT_DIR) === "dist") {
    return parent;
  }
  if (fs.existsSync(path.join(parent, "plugin.json"))) {
    return parent;
  }
  return parent;
}

function resolveDefaultAppHtmlPath(pluginRoot: string): string {
  const candidates = [
    path.join(CURRENT_DIR, "app.html"),
    path.join(pluginRoot, "dist", "app.html"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[1]!;
}

function nearestExistingLocalRoot(rawPath: string): string | undefined {
  const trimmed = rawPath.trim().replace(/^\\\\\?\\(?=[a-zA-Z]:[\\/])/, "");
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed) || /^[a-zA-Z]:$/.test(trimmed)) return undefined;
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) return undefined;
  let current = path.resolve(trimmed);
  while (true) {
    if (fs.existsSync(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function getAllowedDataBaseRoots(pluginRoot: string, explicitDataDir?: string): string[] {
  const candidates = [
    pluginRoot,
    os.homedir(),
    os.tmpdir(),
    process.env.LOCALAPPDATA,
    process.env.APPDATA,
    process.env.XDG_DATA_HOME,
    process.env.PLUGIN_DATA,
    process.env.GOBP_DATA_DIR,
    explicitDataDir,
  ];
  const roots: string[] = [];
  for (const c of candidates) {
    if (!c) continue;
    const existing = nearestExistingLocalRoot(c);
    if (existing && !roots.includes(existing)) {
      roots.push(existing);
    }
  }
  return roots;
}

function loadAppHtml(explicitPath?: string): string {
  const pluginRoot = resolvePluginRoot();
  const envOverride = process.env.GOBP_APP_HTML?.trim();
  const target = explicitPath || envOverride || resolveDefaultAppHtmlPath(pluginRoot);
  const resolved = path.resolve(target);

  // Confine default & env overrides strictly inside pluginRoot; explicit programmatic option allowed for tests within its root
  const allowedRoot = explicitPath ? path.dirname(path.resolve(explicitPath)) : pluginRoot;
  const canonical = assertContainedPath(resolved, [allowedRoot]);

  // Check extension AFTER symlink resolution so intra-plugin symlinks to .json/.env cannot bypass
  const ext = path.extname(canonical).toLowerCase();
  if (ext !== ".html" && ext !== ".htm") {
    throw new SecurityError("INVALID_HTML_EXT", `App HTML override must end with .html or .htm: ${ext || "(none)"}`);
  }

  let fd: number | undefined;
  try {
    fd = fs.openSync(canonical, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error("App HTML path is not a regular file");
    }
    if (stat.size === 0 || stat.size > MAX_APP_HTML_BYTES) {
      throw new Error(`App HTML size out of bounds (${stat.size} bytes)`);
    }
    const buf = Buffer.alloc(stat.size);
    let readTotal = 0;
    while (readTotal < stat.size) {
      const n = fs.readSync(fd, buf, readTotal, stat.size - readTotal, readTotal);
      if (n === 0) break;
      readTotal += n;
    }
    return (readTotal === buf.length ? buf : buf.subarray(0, readTotal)).toString("utf8");
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

function clipBacklogForInitialPayload(items: readonly BacklogItem[], limit: number, maxBodyChars: number): BacklogItem[] {
  return items.slice(0, limit).map((item) =>
    item.body.length <= maxBodyChars
      ? item
      : { ...item, body: `${item.body.slice(0, Math.max(0, maxBodyChars - 1))}…` },
  );
}

function safeErrorMessage(error: unknown): string {
  if (error instanceof SecurityError) {
    return redactSecrets(`${error.code}: ${error.message}`);
  }
  if (error instanceof Error) {
    return redactSecrets(error.message).slice(0, 400);
  }
  return "Unexpected offline server error";
}

function errorResult(error: unknown) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: `Error: ${safeErrorMessage(error)}` }],
  };
}

function jsonResult(summaryText: string, data: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: summaryText }],
    structuredContent: data,
  };
}

const RecipientSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("general") }),
  z.object({
    mode: z.literal("target"),
    conversationId: SESSION_ID_SCHEMA,
    role: z.string().min(1).max(120),
    typeName: z.string().min(1).max(120),
    syntaxToken: z.string().min(1).max(128),
  }),
]);

export interface GobpToolResponse {
  readonly isError?: boolean;
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
  readonly structuredContent?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export function resolveServerSurface(
  options: Pick<ServerOptions, "surface" | "opencodeDbPath" | "sessionSource" | "brainRoot"> = {},
): ServerSurface {
  const envSurface = process.env.GOBP_SURFACE?.trim().toLowerCase();
  if (options.surface === "opencode" || options.surface === "antigravity") {
    return options.surface;
  }
  if (envSurface === "opencode" || envSurface === "antigravity") {
    return envSurface;
  }
  const resolved = resolveSessionSource({
    ...(options.opencodeDbPath !== undefined ? { opencodeDbPath: options.opencodeDbPath } : {}),
    ...(options.sessionSource !== undefined ? { sessionSource: options.sessionSource } : {}),
    ...(options.brainRoot !== undefined ? { brainRoot: options.brainRoot } : {}),
  });
  // Any explicit OpenCode source (--opencode_db / --source=opencode / GOBP_OPENCODE_DB) selects the OpenCode
  // surface, which exposes all 20 tools to the model.
  return resolved.source === "opencode" ? "opencode" : "antigravity";
}

export function createGobpServer(options: ServerOptions = {}): {
  server: McpServer;
  store: BacklogStore;
  threadStore: ThreadStore;
  reviewStore: ReviewSettingsStore;
  proofOptions: ProofReaderOptions;
  resolvedDataDir: string;
  surface: ServerSurface;
  callTool: (name: string, args?: Record<string, unknown>) => Promise<GobpToolResponse>;
} {
  const pluginRoot = resolvePluginRoot();
  const surface = resolveServerSurface(options);
  const isOpencodeSurface = surface === "opencode";
  const appOnlyVisibility: readonly string[] = isOpencodeSurface ? ["model", "app"] : ["app"];
  const rawProofOptions: ProofReaderOptions = {
    ...(options.brainRoot !== undefined ? { brainRoot: options.brainRoot } : {}),
    ...(options.opencodeDbPath !== undefined ? { opencodeDbPath: options.opencodeDbPath } : {}),
    ...(options.sessionSource !== undefined ? { sessionSource: options.sessionSource } : {}),
    ...(options.omaAgentsRoot !== undefined ? { omaAgentsRoot: options.omaAgentsRoot } : {}),
    ...(options.workspaceAgentsRoot !== undefined ? { workspaceAgentsRoot: options.workspaceAgentsRoot } : {}),
    ...(options.workspacePluginsRoot !== undefined ? { workspacePluginsRoot: options.workspacePluginsRoot } : {}),
    ...(options.teamsRoot !== undefined ? { teamsRoot: options.teamsRoot } : {}),
    ...(options.allowedRoots !== undefined ? { allowedRoots: options.allowedRoots } : {}),
  };
  const resolvedSource = resolveSessionSource(rawProofOptions);
  const proofOptions: ProofReaderOptions = {
    ...rawProofOptions,
    ...(resolvedSource.source === "opencode" && resolvedSource.opencodeDbPath !== undefined
      ? { opencodeDbPath: resolvedSource.opencodeDbPath, sessionSource: "opencode" as const }
      : {}),
  };
  const defaultDataDir = isOpencodeSurface ? getDefaultOpencodeDataDir() : getDefaultDataDir();
  const resolvedDataDir = options.dataDir ?? defaultDataDir;
  const allowedDataRoots = getAllowedDataBaseRoots(pluginRoot, resolvedDataDir);
  const store = new BacklogStore(resolvedDataDir, allowedDataRoots);
  const threadStore = new ThreadStore(resolvedDataDir, allowedDataRoots);
  const reviewStore = new ReviewSettingsStore(resolvedDataDir, allowedDataRoots);

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { resources: {}, tools: {} } },
  );

  // Registry of the exact same handlers used by both MCP stdio and the standalone panel HTTP bridge.
  interface ToolRegistryEntry {
    readonly inputShape: Record<string, z.ZodTypeAny>;
    readonly handler: (args: Record<string, unknown>) => Promise<GobpToolResponse>;
  }
  const toolRegistry = new Map<string, ToolRegistryEntry>();
  const registerTool = (
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema?: Record<string, any>;
      annotations?: Record<string, unknown>;
      _meta?: Record<string, unknown>;
    },
    handler: (args: any) => Promise<any>,
  ): unknown => {
    toolRegistry.set(name, {
      inputShape: (config.inputSchema ?? {}) as Record<string, z.ZodTypeAny>,
      handler: handler as (args: Record<string, unknown>) => Promise<GobpToolResponse>,
    });
    return registerAppTool(server, name, config as never, handler as never);
  };

  async function callTool(name: string, rawArgs: Record<string, unknown> = {}): Promise<GobpToolResponse> {
    const entry = toolRegistry.get(name);
    if (!entry) {
      return errorResult(new Error(`Unknown tool: ${name}`)) as GobpToolResponse;
    }
    const parsed = z.object(entry.inputShape).safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return errorResult(new Error(`Invalid arguments for ${name}: ${detail}`)) as GobpToolResponse;
    }
    try {
      return (await entry.handler(parsed.data as Record<string, unknown>)) as GobpToolResponse;
    } catch (error) {
      return errorResult(error) as GobpToolResponse;
    }
  }

  // 1. Offline single-file SEP-1865 UI Resource
  const uiResourceMeta = {
    ui: {
      prefersBorder: false,
      permissions: {
        clipboardWrite: {},
      },
      csp: {
        connectDomains: [] as string[],
        resourceDomains: [] as string[],
        frameDomains: [] as string[],
        baseUriDomains: [] as string[],
      },
    },
  };

  registerAppResource(
    server,
    "Orchestrators & Backlog Panel",
    APP_URI,
    {
      description:
        "Offline SEP-1865 MCP App for Orchestrator hierarchy proof inspection, backlog management, and [recipient]/{recipient} targeting.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: uiResourceMeta,
    },
    async (uri) => {
      const html = loadAppHtml(options.appHtmlPath);
      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: uiResourceMeta,
          },
        ],
      };
    },
  );

  function pickActiveSessionId(requested?: string): string | undefined {
    if (requested && isValidSessionId(requested)) {
      return requested;
    }
    const sessions = listAvailableSessions(proofOptions);
    return sessions[0]?.sessionId;
  }

  function resolveReadableAntigravitySessionRoot(): string | null {
    const root = proofOptions.brainRoot ?? getDefaultBrainRoot();
    try {
      if (fs.existsSync(root) && fs.statSync(root).isDirectory()) {
        return fs.realpathSync(root);
      }
    } catch {}
    return null;
  }

  function sessionDirectoryExists(sessionId: string, root: string | null): boolean {
    if (!root || !isValidUuid(sessionId)) return false;
    try {
      const dir = path.join(root, sessionId);
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return false;
      const rel = path.relative(root, dir);
      return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    } catch {
      return false;
    }
  }

  async function buildThreadViewsFor(
    threads: readonly MetaThread[],
    sessions?: readonly SessionSummary[],
  ): Promise<{ views: ThreadView[]; metadata: Record<string, ThreadMemberMetadata> }> {
    const sessionList = sessions ?? listAvailableSessions(proofOptions);
    const sessionByLower = new Map(sessionList.map((session) => [session.sessionId.toLowerCase(), session] as const));
    const memberIds = new Map<string, string>();
    for (const thread of threads) {
      for (const member of thread.members) {
        memberIds.set(member.sessionId.toLowerCase(), member.sessionId);
      }
    }
    let readableRoot: string | null | undefined;
    const metadata: Record<string, ThreadMemberMetadata> = {};
    for (const [lower, original] of memberIds) {
      const session = sessionByLower.get(lower);
      if (!session) {
        if (readableRoot === undefined) readableRoot = resolveReadableAntigravitySessionRoot();
        const fallback = sessionDirectoryExists(original, readableRoot)
          ? buildThreadMemberMetadata(original, { sessionId: original, liveStatus: "idle" })
          : buildThreadMemberMetadata(original, undefined);
        metadata[lower] = fallback;
        metadata[original] = fallback;
        continue;
      }
      let source: ThreadSessionSource = {
        sessionId: session.sessionId,
        modifiedAt: session.modifiedAt,
        liveStatus: session.liveStatus,
        childCount: session.childCount,
        isLikelySubagent: session.isLikelySubagent,
      };
      try {
        const root = loadSessionTree(session.sessionId, proofOptions).root;
        source = {
          ...source,
          root: {
            role: root.role,
            typeName: root.typeName,
            kind: root.kind,
            workspaceUris: root.workspaceUris,
            liveStatus: root.liveStatus,
            lastSeenAt: root.lastSeenAt,
            createdAt: root.createdAt,
          },
        };
      } catch {}
      const meta = buildThreadMemberMetadata(session.sessionId, source);
      metadata[lower] = meta;
      metadata[original] = meta;
    }
    return { views: buildThreadViews(threads, metadata), metadata };
  }

  async function viewForThread(thread: MetaThread): Promise<{ view: ThreadView | null; totalCount: number }> {
    const { views } = await buildThreadViewsFor([thread]);
    const totalCount = (await threadStore.list({ includeArchived: true })).length;
    return { view: views[0] ?? null, totalCount };
  }

  // 2. Entrypoint Tools
  //    - open_orchestrator_panel: the single global sidebar entry (back-compat, widened defaultTab).
  //    - open_agents_panel / open_backlog_panel / open_review_policy_panel / open_stalled_agents_panel:
  //      one aux_pane entry each in the side pane "+" menu. All share one payload builder and return `view`.
  async function buildPanelResult(input: {
    readonly panelTitle: string;
    readonly view: PanelView;
    readonly defaultTab: PanelDefaultTab;
    readonly sessionId?: string;
    readonly focusScopeId?: string;
  }) {
    // Defense in depth: Zod already enforces session ID shape on the wire, but never trust unvalidated IDs here.
    if (input.sessionId !== undefined && !isValidSessionId(input.sessionId)) {
      throw new SecurityError("INVALID_SESSION_ID", "sessionId must be a UUID or OpenCode session ID (ses_...)");
    }
    if (input.focusScopeId !== undefined && !isValidSessionId(input.focusScopeId)) {
      throw new SecurityError("INVALID_SCOPE_ID", "scopeId must be a UUID or OpenCode session ID (ses_...)");
    }
    const { view, defaultTab } = input;
    const panel = options.getPanelInfo?.();
    const panelFields: Record<string, unknown> = panel
      ? { panelUrl: panel.bootstrapUrl, panelBaseUrl: panel.url }
      : {};
    const routing: Record<string, unknown> = {
      view,
      defaultTab,
      ...(input.focusScopeId !== undefined ? { focusScopeId: input.focusScopeId } : {}),
      ...panelFields,
    };
    const sessions = listAvailableSessions(proofOptions);
    const activeSessionId = input.sessionId ?? sessions[0]?.sessionId;
    const tree = activeSessionId ? loadSessionTree(activeSessionId, proofOptions) : null;
    const allThreads = await threadStore.list({ includeArchived: true });
    const { views: threadViews } = await buildThreadViewsFor(allThreads, sessions);
    const backlogItems = await store.list();
    const effectivePolicies = tree ? await reviewStore.resolveAllForTree(tree) : {};
    const reviewSummaryByScopeId: Record<string, ReviewSummaryBadge> = {};
    for (const [id, resolved] of Object.entries(effectivePolicies)) {
      reviewSummaryByScopeId[id] = summarizeEffectivePolicy(resolved);
    }
    const stallSummary = tree
      ? detectStalledAgents(tree, {
          backlogItems,
          allowedRoots: proofOptions.allowedRoots ?? [proofOptions.brainRoot ?? getDefaultBrainRoot()],
          reviewPoliciesByNodeId: Object.fromEntries(
            Object.entries(effectivePolicies).map(([id, res]) => [id, { ralphLoop: res.effective.ralphLoop }]),
          ),
        }).summary
      : null;

    // Enforce <= ~900 KiB structuredContent cap for Antigravity's 1 MiB trajectory step limit
    const attempts: Array<{ preview: number; backlogLimit: number; bodyChars: number; sessLimit: number }> = [
      { preview: 240, backlogLimit: MAX_INITIAL_BACKLOG_ITEMS, bodyChars: 4096, sessLimit: 50 },
      { preview: 80, backlogLimit: 50, bodyChars: 512, sessLimit: 30 },
      { preview: 0, backlogLimit: 25, bodyChars: 160, sessLimit: 20 },
      { preview: 0, backlogLimit: 10, bodyChars: 80, sessLimit: 10 },
      { preview: 0, backlogLimit: 0, bodyChars: 0, sessLimit: 10 },
    ];

    let payload: Record<string, unknown> = {};
    let truncated = false;
    for (let i = 0; i < attempts.length; i++) {
      const cfg = attempts[i]!;
      const clippedBacklog = clipBacklogForInitialPayload(backlogItems, cfg.backlogLimit, cfg.bodyChars);
      const wasClipped =
        i > 0 ||
        backlogItems.length > cfg.backlogLimit ||
        clippedBacklog.some((c, idx) => c.body.length !== backlogItems[idx]!.body.length);
      payload = {
        ...routing,
        ...panelFields,
        sessions: sessions.slice(0, cfg.sessLimit),
        activeSessionId: activeSessionId ?? null,
        tree: tree ? serializeSessionTree(tree, cfg.preview) : null,
        ...(stallSummary ? { stallSummary } : {}),
        ...(tree && i < 3 ? { reviewSummaryByScopeId } : {}),
        threads: threadViews,
        backlogCount: backlogItems.length,
        backlogItems: clippedBacklog,
        ...(wasClipped ? { truncated: true } : {}),
      };
      const bytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
      truncated = wasClipped;
      if (bytes <= MAX_STRUCTURED_RESULT_BYTES) {
        break;
      }
      if (i === attempts.length - 1) {
        // Hard fallback: omit oversized tree completely when even compact metadata exceeds trajectory budget
        payload = {
          ...routing,
          ...panelFields,
          sessions: sessions.slice(0, 10),
          activeSessionId: activeSessionId ?? null,
          tree: null,
          treeTruncated: true,
          threads: [],
          threadsTruncated: true,
          backlogCount: backlogItems.length,
          backlogItems: [],
          truncated: true,
        };
        truncated = true;
      }
    }

    const focusNote = input.focusScopeId !== undefined ? `; focus scope ${input.focusScopeId.slice(0, 8)}` : "";
    const summary = tree
      ? `Opened ${input.panelTitle} panel (view=${view}) for session ${tree.sessionId} (${tree.stats.nodeCount} nodes: ${tree.stats.runningCount} running, ${tree.stats.idleCount} idle, ${tree.stats.killedCount} killed; ${backlogItems.length} backlog items; ${allThreads.length} threads${stallSummary ? `; ${stallSummary.stalledCount} stalled` : ""}${focusNote}${truncated ? ", truncated for trajectory cap" : ""}).`
      : `Opened ${input.panelTitle} panel (view=${view}; no local session transcripts found; ${backlogItems.length} backlog items; ${allThreads.length} threads${focusNote}).`;

    return jsonResult(summary, payload);
  }

  registerTool(
        "open_orchestrator_panel",
    {
      title: "Orchestrators & Backlog",
      description:
        "Open the offline Orchestrators & Backlog app (global sidebar entry) showing root/sub-orchestrators, OMA-typed subagents, proof drawers, prompt/note backlog, review policy, stalled agents, and the [recipient]/{recipient} targeted composer. Optional defaultTab selects the initial view.",
      inputSchema: {
        sessionId: SESSION_ID_SCHEMA.optional(),
        defaultTab: z.enum(PANEL_DEFAULT_TABS).optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ["model", "app"],
        },
        "com.google.antigravity/ui": {
          entrypoints: [{ type: "global", title: "Orchestrators & Backlog" }],
        },
      },
    },
    async (args: { sessionId?: string; defaultTab?: PanelDefaultTab }) => {
      try {
        const defaultTab = args?.defaultTab ?? "orchestrators";
        return await buildPanelResult({
          panelTitle: "Orchestrators & Backlog",
          view: viewForDefaultTab(defaultTab),
          defaultTab,
          ...(args?.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  for (const entry of AUX_PANE_ENTRYPOINTS) {
    const inputSchema = entry.acceptsScopeId
      ? { sessionId: SESSION_ID_SCHEMA.optional(), scopeId: SESSION_ID_SCHEMA.optional() }
      : { sessionId: SESSION_ID_SCHEMA.optional() };
    registerTool(
            entry.toolName,
      {
        title: entry.title,
        description: entry.description,
        inputSchema,
        annotations: { readOnlyHint: true },
        _meta: {
          ui: {
            resourceUri: APP_URI,
            visibility: ["model", "app"],
          },
          "com.google.antigravity/ui": {
            entrypoints: [{ type: "aux_pane", title: entry.title, hideFloatingComposer: true }],
          },
        },
      },
      async (args: { sessionId?: string; scopeId?: string }) => {
        try {
          return await buildPanelResult({
            panelTitle: entry.title,
            view: entry.view,
            defaultTab: defaultTabForView(entry.view),
            ...(args?.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
            ...(entry.acceptsScopeId && args?.scopeId !== undefined ? { focusScopeId: args.scopeId } : {}),
          });
        } catch (error) {
          return errorResult(error);
        }
      },
    );
  }

  // 3. App-only Session & Proof Tools
  registerTool(
        "app_list_sessions",
    {
      title: "List Local Sessions",
      description: "List local Antigravity brain sessions tagged with child count and subagent status.",
      inputSchema: {
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: { limit?: number }) => {
      try {
        const all = listAvailableSessions(proofOptions);
        const sessions = args?.limit ? all.slice(0, args.limit) : all;
        return jsonResult(`Found ${sessions.length} sessions.`, { sessions, total: all.length });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_get_session_tree",
    {
      title: "Get Session Orchestrator Tree",
      description: "Load the full orchestrator-first hierarchy tree for a given session UUID.",
      inputSchema: {
        sessionId: SESSION_ID_SCHEMA.optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: { sessionId?: string }) => {
      try {
        const sessionId = pickActiveSessionId(args?.sessionId);
        if (!sessionId) {
          return jsonResult("No local session transcripts available.", { tree: null, activeSessionId: null });
        }
        const tree = loadSessionTree(sessionId, proofOptions);
        const backlogItems = await store.list();
        const effectivePolicies = await reviewStore.resolveAllForTree(tree);
        const reviewSummaryByScopeId: Record<string, ReviewSummaryBadge> = {};
        for (const [id, resolved] of Object.entries(effectivePolicies)) {
          reviewSummaryByScopeId[id] = summarizeEffectivePolicy(resolved);
        }
        const stallSummary = detectStalledAgents(tree, {
          backlogItems,
          allowedRoots: proofOptions.allowedRoots ?? [proofOptions.brainRoot ?? getDefaultBrainRoot()],
          reviewPoliciesByNodeId: Object.fromEntries(
            Object.entries(effectivePolicies).map(([id, res]) => [id, { ralphLoop: res.effective.ralphLoop }]),
          ),
        }).summary;
        return jsonResult(`Loaded session tree for ${sessionId} (${tree.stats.nodeCount} nodes; ${stallSummary.stalledCount} stalled).`, {
          activeSessionId: sessionId,
          tree: serializeSessionTree(tree),
          stallSummary,
          reviewSummaryByScopeId,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_get_agent_proof",
    {
      title: "Get Agent Metadata Proof Packet",
      description:
        "Fetch the complete redacted MetadataProofPacket (invocation/kill proof refs, SHA-256 excerpt hash, OMA proof, lineage) for one conversation node.",
      inputSchema: {
        sessionId: SESSION_ID_SCHEMA,
        conversationId: SESSION_ID_SCHEMA,
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: { sessionId: string; conversationId: string }) => {
      try {
        const proof = getAgentProof(args.sessionId, args.conversationId, proofOptions);
        if (!proof) {
          return errorResult(new Error(`Node ${args.conversationId} not found in session ${args.sessionId}`));
        }
        return jsonResult(`Loaded proof packet for ${args.conversationId}.`, { proof });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  // 4. App-only Durable Backlog Tools
  registerTool(
        "app_list_backlog",
    {
      title: "List Backlog Items",
      description: "List durable offline prompts and notes from ${PLUGIN_DATA}/backlog.json.",
      inputSchema: {
        status: z.enum(["draft", "held", "sent"]).optional(),
        kind: z.enum(["prompt", "note"]).optional(),
        tag: z.string().max(48).optional(),
        conversationId: z.string().max(128).optional(),
        dispatchMode: z.enum(["existing", "spawn-new-orchestrator"]).optional(),
        query: z.string().max(200).optional(),
        threadId: z.string().max(128).optional(),
        linkedProject: z.string().max(240).optional(),
        harnessKind: HARNESS_KIND_SCHEMA.optional(),
        depth: z.number().int().min(0).max(64).optional(),
        isOrchestrator: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: BacklogFilter) => {
      try {
        const items = await store.list(args);
        const allItems = await store.list();
        const tagSet = new Set<string>();
        for (const item of allItems) {
          for (const tag of item.tags) tagSet.add(tag);
        }
        return jsonResult(`Loaded ${items.length} backlog items.`, {
          items,
          totalCount: allItems.length,
          allTags: Array.from(tagSet).sort((a, b) => a.localeCompare(b)),
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_upsert_backlog_item",
    {
      title: "Upsert Backlog Item",
      description: "Create or update a prompt or note in the offline backlog store.",
      inputSchema: {
        id: z.string().max(128).optional(),
        kind: z.enum(["prompt", "note"]).optional(),
        title: z.string().min(1).max(240),
        body: z.string().max(65536),
        status: z.enum(["draft", "held", "sent"]).optional(),
        tags: z.array(z.string().max(48)).max(20).optional(),
        order: z.number().finite().optional(),
        dispatchMode: z.enum(["existing", "spawn-new-orchestrator"]).optional(),
        newOrchestratorRole: z.string().max(120).optional(),
        spawnScope: z.enum(["nested-sub-orchestrator", "new-session"]).optional(),
        recipient: RecipientSchema.optional(),
        threadId: z.string().max(128).optional(),
        linkedProjects: z.array(z.string().max(240)).max(50).optional(),
        harnessKind: HARNESS_KIND_SCHEMA.optional(),
        replyTarget: z
          .union([
            z.string().max(240),
            z.object({
              threadId: z.string().max(240).optional(),
              sessionId: z.string().max(128).optional(),
              agentId: z.string().max(128).optional(),
              label: z.string().max(240).optional(),
            }),
          ])
          .optional(),
        depth: z.number().int().min(0).max(64).optional(),
        isOrchestrator: z.boolean().optional(),
        sentAt: z.string().max(64).optional(),
        createdAt: z.string().max(64).optional(),
      },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: BacklogUpsertInput) => {
      try {
        // Leave recipient undefined on partial updates so BacklogStore preserves existing target binding
        const saved = await store.upsert(args);
        const allItems = await store.list();
        return jsonResult(`Saved backlog item '${saved.title}' (${saved.id}).`, {
          item: saved,
          totalCount: allItems.length,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_delete_backlog_item",
    {
      title: "Delete Backlog Item",
      description: "Delete a backlog item by ID from the offline backlog store.",
      inputSchema: {
        id: z.string().min(1).max(128),
      },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: { id: string }) => {
      try {
        const deleted = await store.delete(args.id);
        const allItems = await store.list();
        return jsonResult(
          deleted ? `Deleted backlog item ${args.id}.` : `Backlog item ${args.id} not found.`,
          { deleted, id: args.id, totalCount: allItems.length },
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_reorder_backlog",
    {
      title: "Reorder Backlog Items",
      description: "Persist a new display order for backlog items.",
      inputSchema: {
        orderedIds: z.array(z.string().min(1).max(128)).max(500),
      },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: { orderedIds: string[] }) => {
      try {
        const items = await store.reorder(args.orderedIds);
        return jsonResult(`Reordered ${items.length} backlog items.`, { items });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_export_backlog",
    {
      title: "Export Backlog Backup",
      description: "Export the offline backlog as pretty-printed schemaVersion=1 JSON for backup or sharing.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async () => {
      try {
        const exported = await store.exportBackup();
        return jsonResult(`Exported ${exported.itemCount} backlog item(s).`, exported);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_import_backlog",
    {
      title: "Import Backlog Backup",
      description:
        "Preview or merge a schemaVersion=1 backlog JSON backup offline (never overwrites colliding IDs).",
      inputSchema: {
        rawJson: z.string().min(1).max(36 * 1024 * 1024),
        mode: z.enum(["preview", "merge"]),
      },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: { rawJson: string; mode: "preview" | "merge" }) => {
      try {
        const result = await store.importBackup(args.rawJson, args.mode);
        const msg = !result.ok
          ? `Import rejected: ${result.errors[0] ?? "invalid backup"}`
          : args.mode === "preview"
            ? `Preview: ${result.newIds.length} new, ${result.duplicateIds.length} duplicate(s), ${result.skippedCount} skipped.`
            : `Merged ${result.newIds.length} new item(s) (${result.duplicateIds.length} duplicate(s) skipped).`;
        return jsonResult(msg, result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  // 5. Shared Model + App Tool for `[recipient]` / `{recipient}` Targeting
  registerTool(
        "app_resolve_recipient",
    {
      title: "Resolve Targeted Recipient",
      description:
        "Parse `[recipient]` / `{recipient}` (including `/oma-orchestration [Name] ...`, `/reply-agent {Name} ...`, and `[spawn-new: <Role>] ...`) against the live session hierarchy and return exact conversationId, parentLineage, deliveryMode, and routingInstruction.",
      inputSchema: {
        input: z.string().min(1).max(65536),
        sessionId: SESSION_ID_SCHEMA.optional(),
        callerConversationId: SESSION_ID_SCHEMA.optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: { input: string; sessionId?: string; callerConversationId?: string }) => {
      try {
        const sessionId = pickActiveSessionId(args.sessionId);
        if (!sessionId) {
          return errorResult(new Error("No local session transcripts available to resolve recipient."));
        }
        const tree = loadSessionTree(sessionId, proofOptions);
        const resolution = resolveRecipient(args.input, tree, args.callerConversationId);
        const summary =
          resolution.status === "resolved" && resolution.match
            ? `Resolved '${resolution.token}' -> ${resolution.match.role} (${resolution.match.shortId}, ${resolution.match.liveStatus}, delivery=${resolution.deliveryMode}).`
            : resolution.status === "resolved" && resolution.deliveryMode === "spawn_new_sub_orchestrator"
              ? `Resolved spawn-new directive -> role='${resolution.newOrchestratorRole}' (delivery=spawn_new_sub_orchestrator).`
              : resolution.status === "general"
                ? `Resolved to general session (${sessionId}).`
                : resolution.status === "ambiguous"
                  ? `Ambiguous target '${resolution.token}' (${resolution.candidates.length} candidates).`
                  : `No matching target found for '${resolution.token}'.`;

        return jsonResult(summary, {
          sessionId,
          ...resolution,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  // 6. Shared Model + App 12-Mode Stall Detection & Auto-Recovery Planner Tools
  const StallThresholdsSchema = z
    .object({
      hungToolMs: z.number().int().min(1000).max(86_400_000).optional(),
      silentSubagentMs: z.number().int().min(1000).max(86_400_000).optional(),
      silentOrchestratorMs: z.number().int().min(1000).max(86_400_000).optional(),
      zombieSpawnMs: z.number().int().min(1000).max(86_400_000).optional(),
      errorLoopThreshold: z.number().int().min(2).max(20).optional(),
      reviewFailThreshold: z.number().int().min(1).max(20).optional(),
      pingPongThreshold: z.number().int().min(2).max(40).optional(),
      truncationBurstThreshold: z.number().int().min(2).max(20).optional(),
      humanGateQuestionMs: z.number().int().min(1000).max(86_400_000).optional(),
      mutualWaitMs: z.number().int().min(1000).max(86_400_000).optional(),
      queueIdleMs: z.number().int().min(1000).max(86_400_000).optional(),
      highCacheReadTokens: z.number().int().min(10_000).max(10_000_000).optional(),
    })
    .optional();

  function parseNowIsoOrThrow(nowIso?: string): number {
    if (nowIso === undefined) return Date.now();
    if (!isValidIsoTimestamp(nowIso)) {
      throw new Error("Invalid nowIso: expected strict ISO-8601 timestamp (e.g. 2026-12-19T12:00:00.000Z)");
    }
    return Date.parse(nowIso);
  }

  function shedStallReportToBudget(
    report: Record<string, unknown>,
  ): { payload: Record<string, unknown>; truncated: boolean } {
    const fits = (obj: Record<string, unknown>): boolean =>
      Buffer.byteLength(JSON.stringify(obj), "utf8") <= MAX_STRUCTURED_RESULT_BYTES;
    if (fits(report)) {
      return { payload: report, truncated: false };
    }
    const baseFindings = Array.isArray(report.findings) ? report.findings : [];
    const baseEscalations = Array.isArray(report.humanEscalations) ? report.humanEscalations : [];
    const baseWaiting = Array.isArray(report.waitingOnChildrenIds) ? report.waitingOnChildrenIds : [];
    const baseSummary = (report.summary ?? {}) as Record<string, unknown>;
    const baseByNode = Object.entries((baseSummary.stalledByNodeId ?? {}) as Record<string, unknown>);
    const basePlan = report.recoveryPlan as Record<string, unknown> | null;

    const steps = [
      { f: 100, e: 50, w: 100, n: 200, keepTax: true, keepPlan: true },
      { f: 50, e: 25, w: 50, n: 100, keepTax: false, keepPlan: true },
      { f: 20, e: 10, w: 20, n: 50, keepTax: false, keepPlan: false },
      { f: 5, e: 5, w: 0, n: 10, keepTax: false, keepPlan: false },
      { f: 0, e: 0, w: 0, n: 0, keepTax: false, keepPlan: false },
    ];
    for (const s of steps) {
      const candidate: Record<string, unknown> = {
        ...report,
        findings: baseFindings.slice(0, s.f),
        humanEscalations: baseEscalations.slice(0, s.e),
        waitingOnChildrenIds: baseWaiting.slice(0, s.w),
        summary: {
          ...baseSummary,
          stalledByNodeId: Object.fromEntries(baseByNode.slice(0, s.n)),
        },
        recoveryPlan: s.keepPlan && basePlan
          ? {
              ...basePlan,
              targetNodes: Array.isArray(basePlan.targetNodes) ? basePlan.targetNodes.slice(0, s.f) : [],
              humanEscalations: Array.isArray(basePlan.humanEscalations) ? basePlan.humanEscalations.slice(0, s.e) : [],
              truncated: true,
            }
          : null,
        truncated: true,
      };
      if (!s.keepTax) {
        delete candidate.taxonomy;
      }
      if (fits(candidate)) {
        return { payload: candidate, truncated: true };
      }
    }
    return {
      payload: {
        sessionId: report.sessionId,
        auditedAt: report.auditedAt,
        totalNodes: report.totalNodes,
        stalledNodeCount: report.stalledNodeCount,
        autoRecoverableCount: report.autoRecoverableCount,
        humanGateCount: report.humanGateCount,
        findings: [],
        humanEscalations: [],
        recoveryPlan: null,
        truncated: true,
      },
      truncated: true,
    };
  }

  function shedRecoveryPlanToBudget(
    plan: Record<string, unknown>,
  ): { payload: Record<string, unknown>; truncated: boolean } {
    const fits = (obj: Record<string, unknown>): boolean =>
      Buffer.byteLength(JSON.stringify(obj), "utf8") <= MAX_STRUCTURED_RESULT_BYTES;
    if (fits(plan)) {
      return { payload: plan, truncated: false };
    }
    const baseTargets = Array.isArray(plan.targetNodes) ? plan.targetNodes : [];
    const baseEscalations = Array.isArray(plan.humanEscalations) ? plan.humanEscalations : [];
    const steps = [
      { t: 50, e: 25, dirChars: 24_000 },
      { t: 20, e: 10, dirChars: 12_000 },
      { t: 5, e: 5, dirChars: 6_000 },
      { t: 0, e: 0, dirChars: 2_000 },
    ];
    for (const s of steps) {
      const directive = typeof plan.directive === "string" ? plan.directive.slice(0, s.dirChars) : "";
      const candidate: Record<string, unknown> = {
        ...plan,
        targetNodes: baseTargets.slice(0, s.t),
        humanEscalations: baseEscalations.slice(0, s.e),
        directive,
        directiveBytes: Buffer.byteLength(directive, "utf8"),
        truncated: true,
      };
      if (fits(candidate)) {
        return { payload: candidate, truncated: true };
      }
    }
    return {
      payload: {
        generatedAt: plan.generatedAt,
        sessionId: plan.sessionId,
        spawnScope: plan.spawnScope,
        targetNodes: [],
        humanEscalations: [],
        directive: "",
        directiveBytes: 0,
        truncated: true,
      },
      truncated: true,
    };
  }

  registerTool(
        "app_detect_stalls",
    {
      title: "Detect Stalled Agents (12 Modes)",
      description:
        "Audit the active session hierarchy against all 12 stall failure modes (read-only tail inspection, zero false positives on healthy waiting_on_children parents, separates auto-recoverable stalls from HUMAN_GATE_OR_EXTERNAL_BLOCK escalations).",
      inputSchema: {
        sessionId: SESSION_ID_SCHEMA.optional(),
        nowIso: z.string().max(64).optional(),
        includeTaxonomy: z.boolean().optional(),
        includeBacklog: z.boolean().optional(),
        thresholds: StallThresholdsSchema,
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: {
      sessionId?: string;
      nowIso?: string;
      includeTaxonomy?: boolean;
      includeBacklog?: boolean;
      thresholds?: StallThresholds;
    }) => {
      try {
        const sessionId = pickActiveSessionId(args?.sessionId);
        if (!sessionId) {
          return errorResult(new Error("No local session transcripts available for stall audit."));
        }
        const nowMs = parseNowIsoOrThrow(args?.nowIso);
        const tree = loadSessionTree(sessionId, proofOptions);
        const backlogItems = args?.includeBacklog === false ? [] : await store.list();
        const effectivePolicies = await reviewStore.resolveAllForTree(tree);
        const report = detectStalledAgents(tree, {
          nowMs,
          backlogItems,
          allowedRoots: proofOptions.allowedRoots ?? [proofOptions.brainRoot ?? getDefaultBrainRoot()],
          reviewPoliciesByNodeId: Object.fromEntries(
            Object.entries(effectivePolicies).map(([id, res]) => [id, { ralphLoop: res.effective.ralphLoop }]),
          ),
          ...(args?.thresholds ? { thresholds: args.thresholds } : {}),
        });
        const finalReport = args?.includeTaxonomy ? { ...report, taxonomy: STALL_TAXONOMY } : report;
        const { payload: safeReport, truncated } = shedStallReportToBudget(
          finalReport as unknown as Record<string, unknown>,
        );
        const topCodes = Array.from(new Set(report.findings.map((f) => f.code))).slice(0, 4).join(", ");
        const msg =
          report.stalledNodeCount === 0
            ? `Stall audit clean for ${sessionId}: ${report.healthyCount} healthy (${report.waitingOnChildrenCount} waiting_on_children), ${report.killedCount} killed, 0 stalled.`
            : `Detected ${report.stalledNodeCount} stalled node(s) in ${sessionId} (${report.autoRecoverableCount} auto-recoverable, ${report.humanGateCount} human gate, ${report.waitingOnChildrenCount} healthy waiting_on_children${truncated ? ", truncated" : ""})${topCodes ? ` [${topCodes}]` : ""}.`;
        return jsonResult(msg, safeReport);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_build_stall_recovery_plan",
    {
      title: "Build Stall Recovery & Debugger Plan",
      description:
        "Generate a deterministic, redacted Stall Recovery Orchestrator directive mandating an OMA debug-investigator subagent to diagnose and resolve all auto-recoverable stalled agents while escalating human gates without bypassing them.",
      inputSchema: {
        sessionId: SESSION_ID_SCHEMA.optional(),
        targetConversationId: SESSION_ID_SCHEMA.optional(),
        spawnScope: z.enum(["nested-sub-orchestrator", "new-session"]).optional(),
        nowIso: z.string().max(64).optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: {
      sessionId?: string;
      targetConversationId?: string;
      spawnScope?: "nested-sub-orchestrator" | "new-session";
      nowIso?: string;
    }) => {
      try {
        const sessionId = pickActiveSessionId(args?.sessionId);
        if (!sessionId) {
          return errorResult(new Error("No local session transcripts available to build stall recovery plan."));
        }
        const nowMs = parseNowIsoOrThrow(args?.nowIso);
        const tree = loadSessionTree(sessionId, proofOptions);
        const backlogItems = await store.list();
        const effectivePolicies = await reviewStore.resolveAllForTree(tree);
        const report = detectStalledAgents(tree, {
          nowMs,
          backlogItems,
          allowedRoots: proofOptions.allowedRoots ?? [proofOptions.brainRoot ?? getDefaultBrainRoot()],
          reviewPoliciesByNodeId: Object.fromEntries(
            Object.entries(effectivePolicies).map(([id, res]) => [id, { ralphLoop: res.effective.ralphLoop }]),
          ),
        });
        const plan = buildStallRecoveryPlan(report, {
          ...(args?.targetConversationId ? { targetConversationId: args.targetConversationId } : {}),
          spawnScope: args?.spawnScope ?? "nested-sub-orchestrator",
        });
        const { payload: safePlan, truncated } = shedRecoveryPlanToBudget(
          plan as unknown as Record<string, unknown>,
        );
        const msg =
          plan.targetNodes.length > 0
            ? `Built ${plan.spawnScope} Stall Recovery plan targeting ${plan.targetNodes.length} agent(s) (${plan.humanEscalations.length} human gate escalation(s)${truncated ? ", truncated" : ""}).`
            : `No auto-recoverable stalls matched (${plan.humanEscalations.length} human gate escalation(s)).`;
        return jsonResult(msg, safePlan);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  // 7. Scoped Review, QA Pipeline & Spawn-Policy Objects Tools
  const ReviewPolicyPatchSchema = z
    .object({
      enabled: z.boolean().optional(),
      ralphLoop: z
        .object({
          enabled: z.boolean().optional(),
          minRounds: z.number().int().min(0).max(50).optional(),
          currentRound: z.number().int().min(0).max(500).optional(),
          maxIterations: z.number().int().min(1).max(500).optional(),
          requireUnanimousPass: z.boolean().optional(),
        })
        .optional(),
      qaPipeline: z
        .object({
          preset: z.enum(["fast-3-pass", "custom"]).optional(),
          reviewers: z.array(z.string().max(80)).max(16).optional(),
          allowedModels: z.enum(["gemini-only", "inherit-session", "custom"]).optional(),
          requireInlinePrReviews: z.boolean().optional(),
          requireVisualGate: z.boolean().optional(),
          requireTestsGreen: z.boolean().optional(),
          requireDesignerOnDevTeam: z.boolean().optional(),
          requireFrontendOnDevTeam: z.boolean().optional(),
        })
        .optional(),
      gates: z
        .object({
          failClosed: z.boolean().optional(),
          closeReopenLastCatch: z.boolean().optional(),
          minPassingScore: z.number().min(0).max(10).optional(),
          goldenUiFreeze: z.boolean().optional(),
          autoSpawnStallDebugger: z.boolean().optional(),
        })
        .optional(),
      spawnPolicy: z
        .object({
          allowSpawnSubagents: z.boolean().optional(),
          allowSpawnSubOrchestrators: z.boolean().optional(),
          maxChildSubagents: z.number().int().min(0).max(50).optional(),
          maxNestingDepth: z.number().int().min(1).max(6).optional(),
          allowedAgentTypes: z.array(z.string().max(80)).max(32).optional(),
          handoffRule: z.enum(["auto", "parent-relay-only", "human-gate-required", "deny"]).optional(),
          requirePolicyInheritance: z.boolean().optional(),
        })
        .optional(),
      customProperties: z
        .record(z.string().max(48), z.union([z.string().max(256), z.number().finite(), z.boolean()]))
        .optional(),
      notes: z.string().max(4096).optional(),
    })
    .optional();

  registerTool(
        "app_get_review_settings",
    {
      title: "Get Scoped Review & Spawn Policy Settings",
      description:
        "Inspect hierarchical Review, QA Pipeline, Ralph Loop, Gate, and Spawn-Policy objects (Default -> Session -> Orchestrator -> Subagent) plus presets and spawn charter formatter.",
      inputSchema: {
        sessionId: SESSION_ID_SCHEMA.optional(),
        includeCharterForScopeId: SESSION_ID_SCHEMA.optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: { sessionId?: string; includeCharterForScopeId?: string }) => {
      try {
        const sessionId = pickActiveSessionId(args?.sessionId);
        const scopes = await reviewStore.listScopes();
        const tree = sessionId ? loadSessionTree(sessionId, proofOptions) : null;
        const effectiveByScopeId = tree ? await reviewStore.resolveAllForTree(tree) : {};
        const charterTarget = args?.includeCharterForScopeId
          ? effectiveByScopeId[args.includeCharterForScopeId]
          : undefined;
        const payload: Record<string, unknown> = {
          sessionId: sessionId ?? null,
          presets: REVIEW_POLICY_PRESETS,
          defaults: DEFAULT_REVIEW_POLICY,
          scopes,
          effectiveByScopeId,
          ...(charterTarget ? { spawnCharter: formatSpawnPolicyCharter(charterTarget.effective) } : {}),
        };
        const bytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
        const finalPayload =
          bytes <= MAX_STRUCTURED_RESULT_BYTES
            ? payload
            : {
                sessionId: sessionId ?? null,
                presets: REVIEW_POLICY_PRESETS,
                defaults: DEFAULT_REVIEW_POLICY,
                scopes: {},
                effectiveByScopeId: {},
                truncated: true,
              };
        return jsonResult(
          `Loaded review settings (${Object.keys(scopes).length} stored override(s), ${Object.keys(effectiveByScopeId).length} resolved node(s)).`,
          finalPayload,
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_upsert_review_settings",
    {
      title: "Upsert Scoped Review & Spawn Policy",
      description:
        "Create or update a session/orchestrator/subagent Review, QA Pipeline, Ralph Loop, Gate, or Spawn-Policy object override.",
      inputSchema: {
        scopeType: z.enum(["session", "orchestrator", "subagent"]),
        scopeId: SESSION_ID_SCHEMA,
        preset: z.enum(["fast-3-pass"]).optional(),
        patch: ReviewPolicyPatchSchema,
      },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: {
      scopeType: ReviewScopeType;
      scopeId: string;
      preset?: Exclude<ReviewPipelinePreset, "custom">;
      patch?: ReviewPolicyPatch;
    }) => {
      try {
        const record = await reviewStore.upsertScope(args);
        const resolved = await reviewStore.resolveEffective(args.scopeType, args.scopeId);
        return jsonResult(
          `Saved ${args.scopeType} review policy for ${args.scopeId.slice(0, 8)} (preset=${resolved.effective.qaPipeline.preset}).`,
          { record, resolved, spawnCharter: formatSpawnPolicyCharter(resolved.effective) },
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
        "app_delete_review_settings",
    {
      title: "Reset Scoped Review & Spawn Policy",
      description: "Delete a scope's own review/spawn policy overrides so it inherits from its parent scope or defaults.",
      inputSchema: {
        scopeType: z.enum(["session", "orchestrator", "subagent"]),
        scopeId: SESSION_ID_SCHEMA,
      },
      _meta: { ui: { visibility: appOnlyVisibility } },
    },
    async (args: { scopeType: ReviewScopeType; scopeId: string }) => {
      try {
        const deleted = await reviewStore.deleteScope(args.scopeType, args.scopeId);
        return jsonResult(
          deleted
            ? `Reset ${args.scopeType} policy for ${args.scopeId.slice(0, 8)} to inherited.`
            : `No override existed for ${args.scopeType}:${args.scopeId.slice(0, 8)}.`,
          { deleted, scopeType: args.scopeType, scopeId: args.scopeId },
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  // 9. Offline Thread (linked_projects) / Depth-0 Session (= Orchestrator) Tools
  registerTool(
    "app_list_threads",
    {
      title: "List Threads",
      description:
        "List offline Threads (linked_projects collections with Depth-0 Orchestrator Sessions and HarnessKind metadata) from threads.json, enriched with read-only session metadata.",
      inputSchema: {
        query: z.string().max(200).optional(),
        archived: z.boolean().optional(),
        includeArchived: z.boolean().optional(),
        sessionId: SESSION_ID_SCHEMA.optional(),
        project: z.string().max(240).optional(),
        harnessKind: HARNESS_KIND_SCHEMA.optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: ThreadFilter) => {
      try {
        const threads = await threadStore.list(args);
        const { views } = await buildThreadViewsFor(threads);
        const allThreads = await threadStore.list({ includeArchived: true });
        return jsonResult(`Loaded ${views.length} thread(s) (${allThreads.length} total).`, {
          threads: views,
          totalCount: views.length,
          allThreadsCount: allThreads.length,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
    "app_get_thread",
    {
      title: "Get Thread",
      description: "Load one offline Thread (linked_projects + Depth-0 Orchestrator Sessions) with member-session metadata.",
      inputSchema: {
        id: THREAD_ID_SCHEMA,
      },
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: { id: string }) => {
      try {
        const thread = await threadStore.get(args.id);
        if (!thread) {
          return errorResult(new Error(`Thread not found: ${args.id}`));
        }
        const { views } = await buildThreadViewsFor([thread]);
        return jsonResult(`Loaded thread '${thread.title}' (${thread.members.length} member session(s)).`, {
          thread: views[0],
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
    "app_create_thread",
    {
      title: "Create Thread",
      description:
        "Create an offline Thread: a named collection of linked_projects and Depth-0 Orchestrator Sessions (no messages, context, model, or prompt state).",
      inputSchema: {
        title: z.string().min(1).max(240).optional(),
        name: z.string().min(1).max(240).optional(),
        linkedProjects: z.array(z.string().max(240)).max(50).optional(),
        harnessKind: HARNESS_KIND_SCHEMA.optional(),
        memberSessionIds: z.array(SESSION_ID_SCHEMA).max(200).optional(),
        archived: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: {
      title?: string;
      name?: string;
      linkedProjects?: string[];
      harnessKind?: HarnessKind;
      memberSessionIds?: string[];
      archived?: boolean;
    }) => {
      try {
        const created = await threadStore.create({
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.linkedProjects !== undefined ? { linkedProjects: args.linkedProjects } : {}),
          ...(args.harnessKind !== undefined ? { harnessKind: args.harnessKind } : {}),
          ...(args.memberSessionIds !== undefined ? { memberSessionIds: args.memberSessionIds } : {}),
          ...(args.archived !== undefined ? { archived: args.archived } : {}),
        });
        const { view, totalCount } = await viewForThread(created);
        return jsonResult(`Created thread '${created.title}' (${created.id}).`, {
          thread: view,
          totalCount,
          memberSessionsModified: false,
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
    "app_update_thread",
    {
      title: "Update Thread",
      description:
        "Rename, change linked_projects/HarnessKind, archive/unarchive, or reorder an offline Thread without touching member sessions.",
      inputSchema: {
        id: THREAD_ID_SCHEMA,
        title: z.string().min(1).max(240).optional(),
        name: z.string().min(1).max(240).optional(),
        linkedProjects: z.array(z.string().max(240)).max(50).optional(),
        harnessKind: HARNESS_KIND_SCHEMA.optional(),
        archived: z.boolean().optional(),
        order: z.number().finite().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: {
      id: string;
      title?: string;
      name?: string;
      linkedProjects?: string[];
      harnessKind?: HarnessKind;
      archived?: boolean;
      order?: number;
    }) => {
      try {
        const updated = await threadStore.update(args.id, {
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.linkedProjects !== undefined ? { linkedProjects: args.linkedProjects } : {}),
          ...(args.harnessKind !== undefined ? { harnessKind: args.harnessKind } : {}),
          ...(args.archived !== undefined ? { archived: args.archived } : {}),
          ...(args.order !== undefined ? { order: args.order } : {}),
        });
        const { view, totalCount } = await viewForThread(updated);
        return jsonResult(`Updated thread '${updated.title}' (${updated.id}).`, { thread: view, totalCount });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
    "app_delete_thread",
    {
      title: "Delete Thread",
      description:
        "Delete an offline Thread definition. Member sessions are never deleted or modified; only the grouping is removed.",
      inputSchema: {
        id: THREAD_ID_SCHEMA,
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: { id: string }) => {
      try {
        const deleted = await threadStore.delete(args.id);
        const allThreads = await threadStore.list({ includeArchived: true });
        return jsonResult(
          deleted ? `Deleted thread ${args.id}; member sessions were left intact.` : `Thread ${args.id} not found.`,
          {
            deleted,
            id: args.id,
            totalCount: allThreads.length,
            memberSessionsDeleted: false,
          },
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
    "app_reorder_threads",
    {
      title: "Reorder Threads",
      description: "Persist a new display order for offline Threads.",
      inputSchema: {
        orderedIds: z.array(THREAD_ID_SCHEMA).max(200),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: { orderedIds: string[] }) => {
      try {
        const threads = await threadStore.reorder(args.orderedIds);
        const { views } = await buildThreadViewsFor(threads);
        return jsonResult(`Reordered ${threads.length} thread(s).`, { threads: views });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
    "app_add_thread_member",
    {
      title: "Add Session to Thread",
      description:
        "Add a Depth-0 Orchestrator Session reference to a Thread. Idempotent: adding the same session twice keeps a single membership. Does not modify the session.",
      inputSchema: {
        threadId: THREAD_ID_SCHEMA,
        sessionId: SESSION_ID_SCHEMA,
        alias: z.string().max(120).optional(),
        harnessKind: HARNESS_KIND_SCHEMA.optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: { threadId: string; sessionId: string; alias?: string; harnessKind?: HarnessKind }) => {
      try {
        const result = await threadStore.addMember(
          args.threadId,
          args.sessionId,
          args.alias,
          args.harnessKind,
        );
        const { view, totalCount } = await viewForThread(result.thread);
        return jsonResult(
          result.added
            ? `Added session ${args.sessionId} to thread ${args.threadId}.`
            : `Session ${args.sessionId} is already a member of thread ${args.threadId}.`,
          {
            thread: view,
            added: result.added,
            alreadyMember: !result.added,
            totalCount,
            memberSessionsModified: false,
          },
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
    "app_remove_thread_member",
    {
      title: "Remove Session from Thread",
      description:
        "Remove a session reference from a Thread without deleting or modifying the underlying session.",
      inputSchema: {
        threadId: THREAD_ID_SCHEMA,
        sessionId: SESSION_ID_SCHEMA,
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: { threadId: string; sessionId: string }) => {
      try {
        const result = await threadStore.removeMember(args.threadId, args.sessionId);
        const { view, totalCount } = await viewForThread(result.thread);
        return jsonResult(
          result.removed
            ? `Removed session ${args.sessionId} from thread ${args.threadId}; session left intact.`
            : `Session ${args.sessionId} was not a member of thread ${args.threadId}.`,
          {
            thread: view,
            removed: result.removed,
            totalCount,
            memberSessionsDeleted: false,
          },
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  registerTool(
    "app_reconcile_threads",
    {
      title: "Reconcile Thread Member References",
      description:
        "Preview by default (apply defaults to false). Pass apply: true to remove Thread member references whose local session no longer exists. Threads (even empty ones), existing sessions, and remaining sessions are preserved; refuses when the session root is unreadable.",
      inputSchema: {
        apply: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async (args: { apply?: boolean }) => {
      try {
        const apply = args?.apply === true;
        const sessions = listAvailableSessions(proofOptions);
        const resolvedSource = resolveSessionSource(proofOptions);
        let readableRoot: string | null = null;
        if (resolvedSource.source === "opencode") {
          if (!resolvedSource.opencodeDbPath || !fs.existsSync(resolvedSource.opencodeDbPath)) {
            return errorResult(
              new Error("Session root is unavailable or unreadable; refusing to reconcile Thread memberships."),
            );
          }
        } else {
          readableRoot = resolveReadableAntigravitySessionRoot();
          if (!readableRoot) {
            return errorResult(
              new Error("Session root is unavailable or unreadable; refusing to reconcile Thread memberships."),
            );
          }
        }
        const threads = await threadStore.list({ includeArchived: true });
        const liveIds = new Set(sessions.map((session) => session.sessionId.toLowerCase()));
        for (const thread of threads) {
          for (const member of thread.members) {
            const lower = member.sessionId.toLowerCase();
            if (!liveIds.has(lower) && sessionDirectoryExists(member.sessionId, readableRoot)) {
              liveIds.add(lower);
            }
          }
        }
        if (!apply) {
          let removedCount = 0;
          const affectedThreadIds: string[] = [];
          for (const thread of threads) {
            const removed = thread.members.filter((member) => !liveIds.has(member.sessionId.toLowerCase())).length;
            if (removed > 0) {
              removedCount += removed;
              affectedThreadIds.push(thread.id);
            }
          }
          const { views } = await buildThreadViewsFor(threads, sessions);
          return jsonResult(
            `Preview: ${removedCount} missing member reference(s) across ${affectedThreadIds.length} thread(s). Pass apply: true to remove them.`,
            {
              applied: false,
              removedCount,
              affectedThreadIds,
              threads: views,
            },
          );
        }
        const reconciled = await threadStore.reconcileSessions(liveIds);
        const { views } = await buildThreadViewsFor(reconciled.threads, sessions);
        return jsonResult(
          reconciled.removedCount > 0
            ? `Removed ${reconciled.removedCount} missing member reference(s) from ${reconciled.affectedThreadIds.length} thread(s); sessions untouched.`
            : "No missing Thread member references found.",
          {
            applied: true,
            removedCount: reconciled.removedCount,
            affectedThreadIds: reconciled.affectedThreadIds,
            threads: views,
          },
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return { server, store, threadStore, reviewStore, proofOptions, resolvedDataDir, surface, callTool };
}

function resolveDefaultPanelHtmlPath(pluginRoot: string): string | undefined {
  const candidates = [
    path.join(CURRENT_DIR, "panel.html"),
    path.join(pluginRoot, "dist", "panel.html"),
    path.join(CURRENT_DIR, "app.html"),
    path.join(pluginRoot, "dist", "app.html"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function shouldStartPanel(surface: ServerSurface, cli: ParsedCliArgs): boolean {
  const flag = process.env.GOBP_PANEL?.trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "off") return false;
  if (process.env.GOBP_PANEL_DISABLED?.trim() === "1") return false;
  if (flag === "1" || flag === "true" || flag === "on") return true;
  if (cli.panelHost !== undefined || cli.panelPort !== undefined) return true;
  if (process.env.GOBP_PANEL_PORT?.trim()) return true;
  return surface === "opencode";
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  let panelInfo: PanelToolInfo | undefined;
  let panelHandle: PanelServerHandle | undefined;
  const created = createGobpServer({
    ...(cli.dataDir !== undefined ? { dataDir: cli.dataDir } : {}),
    ...(cli.brainRoot !== undefined ? { brainRoot: cli.brainRoot } : {}),
    ...(cli.opencodeDbPath !== undefined ? { opencodeDbPath: cli.opencodeDbPath } : {}),
    ...(cli.source !== undefined ? { sessionSource: cli.source } : {}),
    ...(cli.surface !== undefined ? { surface: cli.surface } : {}),
    getPanelInfo: () => panelInfo,
  });
  const { server, resolvedDataDir, surface, callTool } = created;

  if (shouldStartPanel(surface, cli)) {
    const panelHtmlPath = resolveDefaultPanelHtmlPath(resolvePluginRoot());
    if (panelHtmlPath !== undefined) {
      try {
        panelHandle = await startPanelServer({
          dataDir: resolvedDataDir,
          callTool: (name, args) => callTool(name, args),
          panelHtmlPath,
          ...(cli.panelHost !== undefined ? { host: cli.panelHost } : {}),
          ...(cli.panelPort !== undefined ? { port: cli.panelPort } : {}),
        });
        const info = panelHandle.info;
        panelInfo = { bootstrapUrl: info.bootstrapUrl, url: info.url, token: info.token };
      } catch {
        // Never let panel startup failures break the stdio MCP server.
        panelHandle = undefined;
        panelInfo = undefined;
      }
    }
  }

  let exiting = false;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  const cleanExit = (): void => {
    if (exiting) return;
    exiting = true;
    const force = setTimeout(() => process.exit(0), 350);
    force.unref();
    if (panelHandle) {
      void panelHandle.close().catch(() => {}).finally(() => process.exit(0));
    } else {
      process.exit(0);
    }
  };
  process.stdin.on("end", () => {
    if (exitTimer || exiting) return;
    // Brief grace window allows async stdout responses to flush on piped initialize+EOF
    exitTimer = setTimeout(cleanExit, 150);
    exitTimer.unref();
  });
  process.on("SIGTERM", cleanExit);
  process.on("SIGINT", cleanExit);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function normalizeEntryPath(p: string): string {
  try {
    const fn = fs.realpathSync.native ?? fs.realpathSync;
    const real = fn(path.resolve(p));
    return process.platform === "win32" ? real.toLowerCase() : real;
  } catch {
    const res = path.resolve(p);
    return process.platform === "win32" ? res.toLowerCase() : res;
  }
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  normalizeEntryPath(process.argv[1]) === normalizeEntryPath(CURRENT_FILE);

if (isDirectEntry) {
  main().catch((error) => {
    process.stderr.write(`gobp fatal: ${safeErrorMessage(error)}\n`);
    process.exit(1);
  });
}
