import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { AutomatonDebuggerStore, AutomatonStepFrame, CompiledAutomaton, StateKind } from "./nl-automaton-compiler.ts";
import type { ClaudeStepDebugger, BreakpointRule } from "./claude-step-debugger.ts";
import type { InteractiveStepQueue } from "./step-queue.ts";
import {
  ACTION_VALUES,
  FORBIDDEN_EXECUTABLE_KEYS,
  MAX_SM_BYTES,
  SM_VERSION,
  STATE_ID_PATTERN,
  EVENT_TOKEN_PATTERN,
  canonicalSmText,
  importSmDocument,
  importSmText,
  isForbiddenKey,
  smIdentity,
  validateSmDocument,
  type SmAction,
  type SmDocument,
  type SmState,
  type SmTransition,
} from "./sm-filetype.ts";
import { parseScxml, serializeScxml, parseXmlDocument, ScxmlDefinitionError } from "./scxml-definition.ts";
import { compileColangToSm as compileOfficialColangToSm } from "../../../colang/src/index.ts";
import { getHarnessDebugAdapter, type HarnessDebugAdapter } from "./harness-debug-adapters.ts";
import { DEBUGGER_REPO_ROOT } from "./harness-debug-service.ts";
import {
  BREAKPOINT_TOOL_CATALOG,
  QUAL_CATALOG,
  capabilitySummaryForHarnessId,
  type NormalizedStructuredDefinition,
  type NormalizedStructuredState,
  type NormalizedStructuredTransition,
} from "../../../core-model/src/index.ts";

export const MAX_COLANG_PROGRAM_BYTES = 262_144;
export const MAX_PROGRAM_STATES = 256;
export const MAX_PROGRAM_TRANSITIONS = 2048;

export type ProgramFormat = "sm" | "scxml" | "co";
export type TargetHarnessFamily = "codex" | "claude" | "antigravity" | "opencode";
export type ProgramTargetOption = TargetHarnessFamily | "auto";

export interface ProgramIssue {
  code: string;
  message: string;
  path?: string;
  line?: number;
  col?: number;
}

export class HarnessProgramError extends Error {
  readonly code: string;
  readonly issues: ProgramIssue[];

  constructor(code: string, message: string, issues: ProgramIssue[] = []) {
    super(message);
    this.name = "HarnessProgramError";
    this.code = code;
    this.issues = issues.length > 0 ? issues : [{ code, message }];
  }
}

export interface ProgramSubagentSpec {
  role: string;
  depth: number;
  trigger: string;
  harness?: TargetHarnessFamily;
}

export interface ProgramQualTarget {
  id: "objective-quality" | "time-to-delivery" | "cost";
  maxCostUsd?: number;
  maxMs?: number;
  minScore?: number;
}

export interface ProgramToolGate {
  stateId: string;
  tool: string;
  action: "pause" | "deny";
  reason: string;
}

export interface ProgramStateCostMeta {
  runtimeKind: StateKind;
  breakpointTools: string[];
  pauseAction: "pause" | "deny";
  costUsd: number;
  latencyMs: number;
}

export interface ProgramTopology {
  thread: {
    id: string;
    linkedProjects: string[];
  };
  session: {
    id: string;
    depth: 0;
    isOrchestrator: true;
    harness: TargetHarnessFamily;
    stealth: boolean;
    subagents: ProgramSubagentSpec[];
  };
  targets: TargetHarnessFamily[];
  toolGates: ProgramToolGate[];
  quals: ProgramQualTarget[];
  stateMeta: Record<string, ProgramStateCostMeta>;
  c4: {
    context: string;
    layer: number;
    thread: string;
    session: string;
  };
}

export interface ParsedHarnessProgram {
  format: ProgramFormat;
  name: string;
  description: string;
  smDocument: SmDocument;
  canonicalSm: string;
  identity: string;
  scxml: string;
  definition: NormalizedStructuredDefinition;
  topology: ProgramTopology;
}

export interface ExistingConfigProbe {
  relativePath: string;
  absolutePath: string;
  exists: boolean;
  hasComments: boolean;
  existingPlugins: string[];
  existingMcpServers: string[];
  existingHookEvents: string[];
  plannedAction: "preserve-untouched" | "backup-and-merge-additive" | "create-additive";
}

export interface CapabilityFallbackNote {
  harnessFamily: TargetHarnessFamily;
  harnessId: string;
  capability: "gates" | "subagents" | "tool-translation" | "stealth";
  requested: string;
  effective: string;
  note: string;
}

export interface PlannedHarnessTarget {
  family: TargetHarnessFamily;
  harnessId: string;
  adapterTitle: string;
  bundledPluginSource: string;
  stagedPluginDirName: string;
  orchestratorAutomatonName: string;
  subagentAutomatonNames: Array<{ role: string; depth: number; trigger: string; automatonName: string }>;
  translatedGates: Array<{
    stateId: string;
    canonicalTool: string;
    nativeToolMatcher: string;
    action: "pause" | "deny";
    reason: string;
  }>;
  gatingMode: "stealth-fail-open" | "live-blocking" | "observe-only";
  capabilities: {
    steps: boolean;
    gates: boolean;
    subagents: boolean;
    perSessionAutomaton: boolean;
  };
  fallbacks: CapabilityFallbackNote[];
}

export interface ProgramQualScoreItem {
  id: "objective-quality" | "time-to-delivery" | "cost";
  label: string;
  direction: "higher" | "lower";
  actualValue: number;
  budgetBound: number | null;
  unit: "usd" | "ms" | "score";
  withinBudget: boolean;
}

export interface ProgramQualEvaluation {
  catalogIds: string[];
  totalCostUsd: number;
  totalLatencyMs: number;
  objectiveScore: number;
  verdict: "within_budget" | "threshold_exceeded";
  items: ProgramQualScoreItem[];
}

export interface HarnessProgramPlan {
  ok: true;
  dryRun: true;
  program: {
    name: string;
    format: ProgramFormat;
    identity: string;
    stateCount: number;
    transitionCount: number;
    initialState: string;
  };
  stealth: {
    enabled: boolean;
    modeLabel: "stealth-fail-open" | "live-blocking";
  };
  topology: ProgramTopology;
  targets: PlannedHarnessTarget[];
  pluginSafety: {
    workspaceDir: string | null;
    nonDestructiveGuarantee: true;
    diskModified: false;
    existingConfigs: ExistingConfigProbe[];
    plannedStagedPlugins: string[];
  };
  qualEvaluation: ProgramQualEvaluation;
}

export interface PluginRollbackRecord {
  schema: 1;
  backupId: string;
  createdAt: string;
  workspaceDir: string;
  programName: string;
  programIdentity: string;
  backedUpFiles: Array<{ relativePath: string; backupPath: string }>;
  createdFiles: string[];
  stagedPluginDirs: string[];
}

export interface AppliedHarnessProgramResult {
  ok: true;
  dryRun: false;
  appliedPlugins: boolean;
  plan: Omit<HarnessProgramPlan, "dryRun">;
  spawned: {
    primaryAutomaton: CompiledAutomaton;
    orchestratorAutomatons: Array<{ family: TargetHarnessFamily; harnessId: string; automaton: CompiledAutomaton }>;
    subagentAutomatons: Array<{
      family: TargetHarnessFamily;
      harnessId: string;
      role: string;
      depth: number;
      trigger: string;
      automaton: CompiledAutomaton;
    }>;
    breakpointRules: BreakpointRule[];
  };
  stealth: { enabled: boolean; updatedAt: string | null };
  pluginStaging: {
    staged: boolean;
    backupDir: string | null;
    rollbackManifestPath: string | null;
    stagedPluginDirs: Record<string, string>;
    patchedFiles: string[];
    preservedExistingPlugins: string[];
  };
  qualEvaluation: ProgramQualEvaluation;
}

export interface PlanHarnessProgramOptions {
  format?: ProgramFormat | "auto";
  fileHint?: string;
  target?: ProgramTargetOption | TargetHarnessFamily[];
  stealth?: boolean;
  workspaceDir?: string;
  repoRoot?: string;
  debuggerBaseUrl?: string;
}

export interface ApplyHarnessProgramOptions extends PlanHarnessProgramOptions {
  store: AutomatonDebuggerStore;
  stepDebugger: ClaudeStepDebugger;
  stepQueue?: InteractiveStepQueue;
  applyPlugins?: boolean;
}

const VALID_HARNESS_FAMILIES = new Set<TargetHarnessFamily>(["codex", "claude", "antigravity", "opencode"]);
const HARNESS_ALIAS_TO_FAMILY: Record<string, TargetHarnessFamily> = {
  codex: "codex",
  "codex-tui": "codex",
  "codex-gui": "codex",
  omx: "codex",
  "oh-my-codex": "codex",
  claude: "claude",
  anthropic: "claude",
  "claude-code": "claude",
  "claude-code-tui": "claude",
  "claude-gui": "claude",
  omc: "claude",
  "oh-my-claudecode": "claude",
  antigravity: "antigravity",
  google: "antigravity",
  agy: "antigravity",
  "antigravity-gui": "antigravity",
  "antigravity-tui": "antigravity",
  opencode: "opencode",
  "opencode-tui": "opencode",
  "opencode-gui": "opencode",
  moore: "opencode",
  oma: "opencode",
};

const FAMILY_DEFAULT_ADAPTER_ID: Record<TargetHarnessFamily, string> = {
  codex: "codex-tui",
  claude: "claude-code-tui",
  antigravity: "antigravity-tui",
  opencode: "opencode-tui",
};

const VALID_QUAL_IDS = new Set<string>(QUAL_CATALOG.map((q) => q.id));
const FORBIDDEN_SCHEME_RE = /^(?:data|file|https?|ftp|wss?|javascript|vbscript):/i;
const FORBIDDEN_COLANG_KEYWORDS = new Set([
  "mutate",
  ...FORBIDDEN_EXECUTABLE_KEYS,
]);

const AGY_TOOL_MAP: Record<string, string> = {
  Bash: "run_command",
  Write: "write_file",
  Edit: "edit_file",
  MultiEdit: "replace_file_content",
  Read: "read_file",
  Glob: "find_by_name",
  Grep: "grep_search",
  Task: "invoke_subagent",
};

const OPENCODE_TOOL_MAP: Record<string, string> = {
  Bash: "bash",
  Write: "write",
  Edit: "edit",
  Read: "read",
  Glob: "glob",
  Grep: "grep",
  Task: "task",
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertSafeToken(value: string, label: string, line?: number): void {
  const trimmed = value.trim();
  if (FORBIDDEN_SCHEME_RE.test(trimmed) || trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
    throw new HarnessProgramError(
      "E_FORBIDDEN_EXEC",
      `Forbidden URL, device, or UNC path in ${label}: "${trimmed}"`,
      [{ code: "E_FORBIDDEN_EXEC", message: `Forbidden URL or UNC path in ${label}`, line }],
    );
  }
  if (FORBIDDEN_COLANG_KEYWORDS.has(trimmed.toLowerCase()) || isForbiddenKey(trimmed)) {
    throw new HarnessProgramError(
      "E_FORBIDDEN_EXEC",
      `Forbidden executable token in ${label}: "${trimmed}"`,
      [{ code: "E_FORBIDDEN_EXEC", message: `Forbidden executable token "${trimmed}"`, line }],
    );
  }
}

function assertValidBreakpointTool(tool: string, label: string, line?: number): void {
  const trimmed = tool.trim();
  if (!BREAKPOINT_TOOL_CATALOG.includes(trimmed)) {
    throw new HarnessProgramError(
      "E_FORBIDDEN_EXEC",
      `Unsupported breakpoint tool "${trimmed}" in ${label} (allowed: ${BREAKPOINT_TOOL_CATALOG.join(", ")})`,
      [{ code: "E_FORBIDDEN_EXEC", message: `Unsupported breakpoint tool "${trimmed}"`, line }],
    );
  }
}

function assertSafeRelativeProjectPath(relPath: string, line?: number): string {
  const trimmed = relPath.trim().replace(/^["']|["']$/g, "");
  if (
    !trimmed ||
    trimmed.includes("..") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[A-Za-z]:/.test(trimmed) ||
    FORBIDDEN_SCHEME_RE.test(trimmed)
  ) {
    throw new HarnessProgramError(
      "E_FORBIDDEN_EXEC",
      `Unsafe linked project path "${trimmed}" (must be a clean relative workspace name without traversal or URL schemes)`,
      [{ code: "E_FORBIDDEN_EXEC", message: `Unsafe linked project path "${trimmed}"`, line }],
    );
  }
  return trimmed;
}

function resolveHarnessFamily(raw: string, line?: number): TargetHarnessFamily {
  const key = raw.trim().toLowerCase();
  const mapped = HARNESS_ALIAS_TO_FAMILY[key];
  if (!mapped) {
    throw new HarnessProgramError(
      "E_INVALID_HARNESS",
      `Unsupported harness "${raw}". Expected one of: codex, claude, antigravity, opencode (or google/anthropic/moore).`,
      [{ code: "E_INVALID_HARNESS", message: `Unsupported harness "${raw}"`, line }],
    );
  }
  return mapped;
}

function inferProgramFormat(source: string, format?: ProgramFormat | "auto", fileHint?: string): ProgramFormat {
  if (format && format !== "auto") {
    if (format === "sm" || format === "scxml" || format === "co") return format;
    throw new HarnessProgramError("E_FORMAT", `Unsupported program format "${String(format)}"`);
  }
  if (fileHint) {
    const lower = fileHint.toLowerCase().trim();
    if (lower.endsWith(".sm") || lower.endsWith(".sm.json")) return "sm";
    if (lower.endsWith(".scxml") || lower.endsWith(".xml")) return "scxml";
    if (lower.endsWith(".co") || lower.endsWith(".colang")) return "co";
  }
  const trimmed = source.replace(/^\uFEFF/, "").trimStart();
  if (trimmed.startsWith("{")) return "sm";
  if (trimmed.startsWith("<")) return "scxml";
  return "co";
}

function parseBracketList(raw: string, line: number): string[] {
  const inner = raw.trim();
  if (!inner.startsWith("[") || !inner.endsWith("]")) {
    throw new HarnessProgramError("E_SYNTAX", `Expected bracketed list [...] at line ${line}`, [
      { code: "E_SYNTAX", message: "Expected bracketed list [...]", line },
    ]);
  }
  const body = inner.slice(1, -1).trim();
  if (!body) return [];
  return body
    .split(",")
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

/**
 * Deterministic, zero-FS, zero-LLM, O(n) LL(1) parser for Moore Colang v0 (.co)
 * lowering strictly to a validated `.sm v0` document (`validateSmDocument()` clean).
 */
export function compileColangProgramToSm(source: string): SmDocument {
  if (typeof source !== "string") {
    throw new HarnessProgramError("E_SYNTAX", "Colang source must be a UTF-8 string");
  }
  const byteLength = Buffer.byteLength(source, "utf8");
  if (byteLength > MAX_COLANG_PROGRAM_BYTES) {
    throw new HarnessProgramError(
      "E_SIZE_CAP",
      `Colang program (${byteLength} bytes) exceeds maximum of ${MAX_COLANG_PROGRAM_BYTES} bytes`,
    );
  }

  const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  let machineName = "";
  let description = "";
  let stealth = false;
  let declaredEvents: string[] | null = null;
  let declaredOutputs: Set<string> | null = null;
  let threadSpec: { id: string; linkedProjects: string[] } | null = null;
  let sessionSpec: { id: string; harness: TargetHarnessFamily } | null = null;
  const subagents: ProgramSubagentSpec[] = [];
  const targets = new Set<TargetHarnessFamily>();
  const quals: ProgramQualTarget[] = [];
  let c4Explicit: Record<string, string | number> = {};

  interface DraftFlow {
    id: string;
    kind: StateKind;
    output: string | null;
    label?: string;
    description?: string;
    breakpointTools: string[];
    pauseAction: "pause" | "deny";
    costUsd?: number;
    latencyMs?: number;
    line: number;
  }

  const flows: DraftFlow[] = [];
  const flowIds = new Set<string>();
  const transitions: SmTransition[] = [];
  const transitionKeys = new Set<string>();

  let section: "before_machine" | "machine_body" | "meta" | "flow" = "before_machine";
  let currentFlow: DraftFlow | null = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const rawLine = lines[idx]!;
    if (rawLine.includes("\t")) {
      throw new HarnessProgramError("E_SYNTAX", `Tab indentation is forbidden at line ${lineNo}; use spaces`, [
        { code: "E_SYNTAX", message: "Tabs are forbidden", line: lineNo },
      ]);
    }
    const commentStripped = rawLine.replace(/#.*$/, "");
    if (!commentStripped.trim()) continue;

    const indent = commentStripped.length - commentStripped.trimStart().length;
    if (indent > 16) {
      throw new HarnessProgramError("E_SIZE_CAP", `Indentation depth exceeds maximum at line ${lineNo}`, [
        { code: "E_SIZE_CAP", message: "Indentation depth limit exceeded", line: lineNo },
      ]);
    }
    const trimmed = commentStripped.trim();

    // Immediate fail-closed checks for Turing loops, Colang 1.0, and FS imports
    const firstWord = trimmed.split(/[\s(:]/)[0] ?? "";
    const lowerFirst = firstWord.toLowerCase();
    if (lowerFirst === "while" || lowerFirst === "for" || lowerFirst === "repeat" || lowerFirst === "loop" || lowerFirst === "use") {
      throw new HarnessProgramError("E_TURING_LOOP", `Unbounded loop or macro "${firstWord}" is forbidden in Moore Colang v0 (line ${lineNo})`, [
        { code: "E_TURING_LOOP", message: `Construct "${firstWord}" is forbidden`, line: lineNo },
      ]);
    }
    if (
      lowerFirst === "define" ||
      lowerFirst === "await" ||
      lowerFirst === "activate" ||
      lowerFirst === "abort" ||
      lowerFirst === "global" ||
      trimmed.includes("...") ||
      /\$[A-Za-z_]/.test(trimmed)
    ) {
      throw new HarnessProgramError(
        "E_COLANG_V1_AMBIGUOUS",
        `Colang 1.0 / LLM / mutable variable construct is forbidden in deterministic Moore Colang v0 (line ${lineNo})`,
        [{ code: "E_COLANG_V1_AMBIGUOUS", message: "Colang 1.0 / $var / ... is forbidden", line: lineNo }],
      );
    }
    if (lowerFirst === "import" || lowerFirst === "exec" || lowerFirst === "eval" || lowerFirst === "spawn") {
      throw new HarnessProgramError("E_FORBIDDEN_EXEC", `Forbidden executable directive "${firstWord}" at line ${lineNo}`, [
        { code: "E_FORBIDDEN_EXEC", message: `Forbidden directive "${firstWord}"`, line: lineNo },
      ]);
    }
    if (lowerFirst === "if" || lowerFirst === "else" || lowerFirst === "elif") {
      throw new HarnessProgramError(
        "E_SYNTAX",
        `Guard branching "${firstWord}" is forbidden in Moore Colang v0; use discrete event tokens (line ${lineNo})`,
        [{ code: "E_SYNTAX", message: "if/else branching is forbidden in v0", line: lineNo }],
      );
    }

    if (section === "before_machine") {
      const m = /^machine\s+([A-Za-z_][A-Za-z0-9_.-]*)(?:\s+kind\s+moore)?\s*:$/.exec(trimmed);
      if (!m) {
        throw new HarnessProgramError("E_SYNTAX", `Expected "machine <id> [kind moore]:" at line ${lineNo}`, [
          { code: "E_SYNTAX", message: "Expected machine header", line: lineNo },
        ]);
      }
      assertSafeToken(m[1]!, "machine id", lineNo);
      machineName = m[1]!;
      section = "machine_body";
      continue;
    }

    // Check top-of-machine block switches (`meta:` or `flow <ID>:`)
    if (indent <= 2 && trimmed === "meta:") {
      section = "meta";
      currentFlow = null;
      continue;
    }

    const flowHeader = /^flow\s+([A-Za-z_][A-Za-z0-9_.-]*)\s*:$/.exec(trimmed);
    if (indent <= 2 && flowHeader) {
      const stateId = flowHeader[1]!;
      assertSafeToken(stateId, "flow state id", lineNo);
      if (!STATE_ID_PATTERN.test(stateId)) {
        throw new HarnessProgramError("E_SYNTAX", `Invalid state id "${stateId}" at line ${lineNo}`);
      }
      if (flowIds.has(stateId)) {
        throw new HarnessProgramError("E_SYNTAX", `Duplicate flow state "${stateId}" at line ${lineNo}`);
      }
      if (flows.length >= MAX_PROGRAM_STATES) {
        throw new HarnessProgramError("E_SIZE_CAP", `Program exceeds ${MAX_PROGRAM_STATES} states`);
      }
      flowIds.add(stateId);
      currentFlow = {
        id: stateId,
        kind: flows.length === 0 ? "initial" : "normal",
        output: null,
        breakpointTools: [],
        pauseAction: "pause",
        line: lineNo,
      };
      flows.push(currentFlow);
      section = "flow";
      continue;
    }

    // If we were inside `meta` and indent returned to machine body level (2), switch back to `machine_body`
    if (section === "meta" && indent <= 2 && !trimmed.includes(":")) {
      section = "machine_body";
    }
    if (section === "meta" && indent <= 2 && /^(alphabet|outputs|thread|session|subagent|targets|@c4|@qual)\b/.test(trimmed)) {
      section = "machine_body";
    }

    if (section === "meta") {
      const kv = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.+)$/.exec(trimmed);
      if (!kv) {
        throw new HarnessProgramError("E_INVALID_META", `Malformed meta entry at line ${lineNo}: "${trimmed}"`);
      }
      const key = kv[1]!;
      const val = kv[2]!.trim().replace(/^["']|["']$/g, "");
      assertSafeToken(key, "meta key", lineNo);
      assertSafeToken(val, `meta.${key}`, lineNo);
      const allowedMeta = new Set(["owner", "c4_layer", "harness_family", "qual_target", "provenance", "description", "stealth"]);
      if (!allowedMeta.has(key)) {
        throw new HarnessProgramError("E_INVALID_META", `Unknown meta key "${key}" at line ${lineNo}`);
      }
      if (key === "description") description = val;
      if (key === "stealth") stealth = val === "true" || val === "1";
      if (key === "harness_family") targets.add(resolveHarnessFamily(val, lineNo));
      if (key === "qual_target") {
        if (!VALID_QUAL_IDS.has(val)) {
          throw new HarnessProgramError(
            "E_INVALID_META",
            `Invalid qual_target "${val}" at line ${lineNo} (expected hyphenated QUAL_CATALOG id: objective-quality | time-to-delivery | cost)`,
          );
        }
        if (!quals.some((q) => q.id === val)) {
          quals.push({ id: val as ProgramQualTarget["id"] });
        }
      }
      if (key === "c4_layer") {
        const layerNum = Number(val);
        if (!Number.isInteger(layerNum) || layerNum < 1 || layerNum > 7) {
          throw new HarnessProgramError("E_INVALID_META", `c4_layer must be an integer 1..7 at line ${lineNo}`);
        }
        c4Explicit.layer = layerNum;
      }
      continue;
    }

    if (section === "machine_body") {
      if (trimmed.startsWith("alphabet ")) {
        const list = parseBracketList(trimmed.slice("alphabet ".length), lineNo);
        for (const ev of list) {
          if (!EVENT_TOKEN_PATTERN.test(ev)) {
            throw new HarnessProgramError("E_SYNTAX", `Invalid event token "${ev}" in alphabet at line ${lineNo}`);
          }
        }
        declaredEvents = list;
        continue;
      }
      if (trimmed.startsWith("outputs ")) {
        const list = parseBracketList(trimmed.slice("outputs ".length), lineNo);
        declaredOutputs = new Set(list);
        continue;
      }
      if (trimmed.startsWith("targets ")) {
        const list = parseBracketList(trimmed.slice("targets ".length), lineNo);
        for (const item of list) targets.add(resolveHarnessFamily(item, lineNo));
        continue;
      }
      if (trimmed.startsWith("thread ")) {
        const tm = /^thread\s+([A-Za-z0-9_.-]+)\s+linked\s+(\[[^\]]*\])\s*$/.exec(trimmed);
        if (!tm) {
          throw new HarnessProgramError("E_SYNTAX", `Expected "thread <id> linked [proj1, ...]" at line ${lineNo}`);
        }
        assertSafeToken(tm[1]!, "thread id", lineNo);
        const linked = parseBracketList(tm[2]!, lineNo).map((p) => assertSafeRelativeProjectPath(p, lineNo));
        const dedup = [...new Map(linked.map((p) => [p.toLowerCase(), p])).values()];
        threadSpec = { id: tm[1]!, linkedProjects: dedup.length > 0 ? dedup : [tm[1]!] };
        continue;
      }
      if (trimmed.startsWith("session ")) {
        if (!/^session\s+orchestrator\b/.test(trimmed)) {
          throw new HarnessProgramError(
            "E_SESSION_ORCHESTRATOR_REQUIRED",
            `Depth-0 session declaration at line ${lineNo} must include "orchestrator" (every Depth-0 Session is an Orchestrator)`,
          );
        }
        const sm = /^session\s+orchestrator\s+([A-Za-z0-9_.-]+)\s+harness\s+([A-Za-z0-9_.-]+)(?:\s+stealth\s+(true|false))?\s*$/.exec(trimmed);
        if (!sm) {
          throw new HarnessProgramError(
            "E_SYNTAX",
            `Expected "session orchestrator <id> harness <harness>" at line ${lineNo}`,
          );
        }
        assertSafeToken(sm[1]!, "session id", lineNo);
        const fam = resolveHarnessFamily(sm[2]!, lineNo);
        sessionSpec = { id: sm[1]!, harness: fam };
        targets.add(fam);
        if (sm[3] === "true") stealth = true;
        continue;
      }
      if (trimmed.startsWith("subagent ")) {
        const subm =
          /^subagent\s+([A-Za-z0-9_.-]+)\s+depth\s+([1-8])\s+trigger\s+([A-Za-z0-9_.:+-]+)(?:\s+harness\s+([A-Za-z0-9_.-]+))?\s*$/.exec(
            trimmed,
          );
        if (!subm) {
          throw new HarnessProgramError(
            "E_SYNTAX",
            `Expected "subagent <role> depth <1..8> trigger <event> [harness <id>]" at line ${lineNo}`,
          );
        }
        const role = subm[1]!;
        const depth = Number(subm[2]!);
        const trigger = subm[3]!;
        assertSafeToken(role, "subagent role", lineNo);
        assertSafeToken(trigger, "subagent trigger", lineNo);
        if (depth > 1 && !subagents.some((s) => s.depth === depth - 1)) {
          throw new HarnessProgramError(
            "E_ORPHAN_SUBAGENT",
            `Orphan depth-${depth} subagent "${role}" at line ${lineNo}: declare a depth-${depth - 1} parent first`,
          );
        }
        const subHarness = subm[4] ? resolveHarnessFamily(subm[4], lineNo) : undefined;
        if (subHarness) targets.add(subHarness);
        subagents.push({ role, depth, trigger, ...(subHarness ? { harness: subHarness } : {}) });
        continue;
      }
      if (trimmed.startsWith("@c4(") && trimmed.endsWith(")")) {
        const body = trimmed.slice(4, -1);
        for (const pair of body.split(",").map((s) => s.trim()).filter(Boolean)) {
          const eq = pair.indexOf("=");
          if (eq <= 0) throw new HarnessProgramError("E_SYNTAX", `Malformed @c4 attribute "${pair}" at line ${lineNo}`);
          const k = pair.slice(0, eq).trim();
          const v = pair.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
          if (!["context", "harness", "thread", "session", "subagent", "layer"].includes(k)) {
            throw new HarnessProgramError("E_SYNTAX", `Unsupported @c4 key "${k}" at line ${lineNo}`);
          }
          assertSafeToken(v, `@c4.${k}`, lineNo);
          c4Explicit[k] = k === "layer" ? Number(v) : v;
        }
        continue;
      }
      if (trimmed.startsWith("@qual(") && trimmed.endsWith(")")) {
        const body = trimmed.slice(6, -1);
        const parts = body.split(",").map((s) => s.trim()).filter(Boolean);
        const qualId = (parts[0] ?? "").replace(/^["']|["']$/g, "");
        if (!VALID_QUAL_IDS.has(qualId)) {
          throw new HarnessProgramError(
            "E_INVALID_QUAL",
            `Invalid @qual "${qualId}" at line ${lineNo} (strictly hyphenated QUAL_CATALOG only: objective-quality, time-to-delivery, cost)`,
          );
        }
        const entry: ProgramQualTarget = { id: qualId as ProgramQualTarget["id"] };
        for (const bound of parts.slice(1)) {
          const [bk, bv] = bound.split("=").map((s) => s.trim());
          const num = Number(bv);
          if (!Number.isFinite(num) || num < 0) {
            throw new HarnessProgramError("E_INVALID_QUAL", `Invalid numeric bound "${bound}" at line ${lineNo}`);
          }
          if (bk === "max_cost_usd") entry.maxCostUsd = num;
          else if (bk === "max_ms") entry.maxMs = num;
          else if (bk === "min_score") entry.minScore = num;
          else throw new HarnessProgramError("E_INVALID_QUAL", `Unknown @qual bound "${bk}" at line ${lineNo}`);
        }
        const existingIdx = quals.findIndex((q) => q.id === entry.id);
        if (existingIdx >= 0) quals[existingIdx] = { ...quals[existingIdx]!, ...entry };
        else quals.push(entry);
        continue;
      }
      if (trimmed.startsWith("@paper") || trimmed.startsWith("@breakpoint")) {
        throw new HarnessProgramError("E_SYNTAX", `Decorator "${firstWord}" is not permitted in Moore Colang v0 (line ${lineNo})`);
      }
      throw new HarnessProgramError("E_SYNTAX", `Unexpected machine directive at line ${lineNo}: "${trimmed}"`);
    }

    if (section === "flow" && currentFlow) {
      if (trimmed.startsWith("kind ")) {
        const k = trimmed.slice(5).trim() as StateKind;
        if (!["initial", "normal", "gate", "accept", "error"].includes(k)) {
          throw new HarnessProgramError("E_SYNTAX", `Invalid state kind "${k}" at line ${lineNo}`);
        }
        currentFlow.kind = k;
        continue;
      }
      if (trimmed.startsWith("output ")) {
        const outVal = trimmed.slice(7).trim().replace(/^["']|["']$/g, "");
        if (!outVal) throw new HarnessProgramError("E_MOORE_OUTPUT_MISSING", `Empty Moore output at line ${lineNo}`);
        assertSafeToken(outVal, "state output", lineNo);
        if (declaredOutputs && !declaredOutputs.has(outVal)) {
          throw new HarnessProgramError(
            "E_OUTPUT_UNDECLARED",
            `Output "${outVal}" at line ${lineNo} is not declared in outputs [...]`,
          );
        }
        currentFlow.output = outVal;
        continue;
      }
      if (trimmed.startsWith("label ")) {
        currentFlow.label = trimmed.slice(6).trim().replace(/^["']|["']$/g, "");
        assertSafeToken(currentFlow.label, "state label", lineNo);
        continue;
      }
      if (trimmed.startsWith("description ")) {
        currentFlow.description = trimmed.slice(12).trim().replace(/^["']|["']$/g, "");
        assertSafeToken(currentFlow.description, "state description", lineNo);
        continue;
      }
      if (trimmed.startsWith("pause ") || trimmed.startsWith("deny ")) {
        const isDeny = trimmed.startsWith("deny ");
        const tools = parseBracketList(trimmed.slice(isDeny ? 5 : 6), lineNo);
        for (const t of tools) {
          assertValidBreakpointTool(t, "breakpoint tool", lineNo);
          if (!currentFlow.breakpointTools.includes(t)) currentFlow.breakpointTools.push(t);
        }
        currentFlow.pauseAction = isDeny ? "deny" : "pause";
        if (currentFlow.kind === "normal") currentFlow.kind = "gate";
        continue;
      }
      if (trimmed.startsWith("cost_usd ")) {
        const num = Number(trimmed.slice(9).trim());
        if (!Number.isFinite(num) || num < 0) {
          throw new HarnessProgramError("E_SYNTAX", `cost_usd must be a non-negative number at line ${lineNo}`);
        }
        currentFlow.costUsd = num;
        continue;
      }
      if (trimmed.startsWith("latency_ms ")) {
        const num = Number(trimmed.slice(11).trim());
        if (!Number.isFinite(num) || num < 0) {
          throw new HarnessProgramError("E_SYNTAX", `latency_ms must be a non-negative number at line ${lineNo}`);
        }
        currentFlow.latencyMs = num;
        continue;
      }
      if (trimmed.startsWith("match ")) {
        const mm = /^match\s+([A-Za-z0-9_.:+-]+)\s*->\s*([A-Za-z_][A-Za-z0-9_.-]*)(?:\s+execute\s+([A-Za-z0-9_-]+))?\s*$/.exec(
          trimmed,
        );
        if (!mm) {
          throw new HarnessProgramError(
            "E_SYNTAX",
            `Expected "match <event> -> <TARGET_STATE> [execute none|log|trace|breakpoint]" at line ${lineNo}`,
          );
        }
        const ev = mm[1]!;
        const target = mm[2]!;
        const actRaw = mm[3];
        if (!EVENT_TOKEN_PATTERN.test(ev)) {
          throw new HarnessProgramError("E_SYNTAX", `Invalid event token "${ev}" at line ${lineNo}`);
        }
        if (declaredEvents && !declaredEvents.includes(ev)) {
          throw new HarnessProgramError("E_SYNTAX", `Event "${ev}" at line ${lineNo} is not declared in alphabet`);
        }
        let action: SmAction | undefined;
        if (actRaw !== undefined) {
          if (actRaw === "mutate" || isForbiddenKey(actRaw) || !(ACTION_VALUES as readonly string[]).includes(actRaw)) {
            throw new HarnessProgramError(
              "E_FORBIDDEN_EXEC",
              `Forbidden or unsupported transition execute action "${actRaw}" at line ${lineNo} (allowed: ${ACTION_VALUES.join(", ")})`,
            );
          }
          if (actRaw !== "none") action = actRaw as SmAction;
        }
        const edgeKey = `${currentFlow.id}\u0000${ev}`;
        if (transitionKeys.has(edgeKey)) {
          throw new HarnessProgramError(
            "E_NONDETERMINISTIC_EDGE",
            `Duplicate deterministic transition from "${currentFlow.id}" on event "${ev}" at line ${lineNo}`,
          );
        }
        if (transitions.length >= MAX_PROGRAM_TRANSITIONS) {
          throw new HarnessProgramError("E_SIZE_CAP", `Program exceeds ${MAX_PROGRAM_TRANSITIONS} transitions`);
        }
        transitionKeys.add(edgeKey);
        transitions.push({
          from: currentFlow.id,
          to: target,
          event: ev,
          ...(action ? { action } : {}),
        });
        continue;
      }
      throw new HarnessProgramError("E_SYNTAX", `Unrecognized flow statement at line ${lineNo}: "${trimmed}"`);
    }
  }

  if (!machineName || flows.length === 0) {
    throw new HarnessProgramError("E_SYNTAX", "Colang program must declare a machine and at least one flow state");
  }

  // Reconcile @c4 conflicts
  if (threadSpec && typeof c4Explicit.thread === "string" && c4Explicit.thread !== threadSpec.id) {
    throw new HarnessProgramError(
      "E_C4_CONFLICT",
      `@c4(thread="${c4Explicit.thread}") conflicts with declared thread "${threadSpec.id}"`,
    );
  }
  if (sessionSpec && typeof c4Explicit.session === "string" && c4Explicit.session !== sessionSpec.id) {
    throw new HarnessProgramError(
      "E_C4_CONFLICT",
      `@c4(session="${c4Explicit.session}") conflicts with declared session "${sessionSpec.id}"`,
    );
  }

  // Ensure exactly one initial state
  const initials = flows.filter((f) => f.kind === "initial");
  if (initials.length === 0) {
    flows[0]!.kind = "initial";
  } else if (initials.length > 1) {
    throw new HarnessProgramError("E_SM_VALIDATION", "Exactly one flow state may have kind initial");
  }
  const initialState = flows.find((f) => f.kind === "initial")!.id;

  const stateMeta: Record<string, Record<string, unknown>> = {};
  const smStates: SmState[] = flows.map((f) => {
    if (f.output === null) {
      throw new HarnessProgramError(
        "E_MOORE_OUTPUT_MISSING",
        `Moore state "${f.id}" (line ${f.line}) is missing required "output <value>"`,
      );
    }
    const smKind = f.kind === "initial" ? "initial" : f.kind === "accept" ? "accept" : "normal";
    if (
      f.kind !== smKind ||
      f.breakpointTools.length > 0 ||
      f.costUsd !== undefined ||
      f.latencyMs !== undefined
    ) {
      stateMeta[f.id] = {
        runtimeKind: f.kind,
        breakpointTools: f.breakpointTools,
        pauseAction: f.pauseAction,
        ...(f.costUsd !== undefined ? { costUsd: f.costUsd } : {}),
        ...(f.latencyMs !== undefined ? { latencyMs: f.latencyMs } : {}),
      };
    }
    return {
      id: f.id,
      kind: smKind,
      output: f.output,
      ...(f.label ? { label: f.label } : {}),
      ...(f.description ? { description: f.description } : {}),
    };
  });

  const primaryHarness: TargetHarnessFamily =
    sessionSpec?.harness ?? ([...targets][0] ?? "opencode");
  const resolvedTargets: TargetHarnessFamily[] =
    targets.size > 0 ? [...targets] : [primaryHarness];

  const mooreExt: Record<string, unknown> = {
    thread: threadSpec ?? { id: "default", linkedProjects: [machineName] },
    session: {
      id: sessionSpec?.id ?? `${machineName}-orchestrator`,
      depth: 0,
      isOrchestrator: true,
      harness: primaryHarness,
      stealth,
      subagents,
    },
    targets: resolvedTargets,
    ...(Object.keys(stateMeta).length > 0 ? { stateMeta } : {}),
    ...(quals.length > 0 ? { quals } : {}),
    c4: {
      context: typeof c4Explicit.context === "string" ? c4Explicit.context : primaryHarness,
      layer: typeof c4Explicit.layer === "number" ? c4Explicit.layer : 3,
      thread: threadSpec?.id ?? "default",
      session: sessionSpec?.id ?? `${machineName}-orchestrator`,
    },
  };

  const doc: SmDocument = {
    sm: SM_VERSION,
    name: machineName,
    ...(description ? { description } : {}),
    machineKind: "moore",
    initialState,
    ...(declaredEvents && declaredEvents.length > 0 ? { events: declaredEvents } : {}),
    states: smStates,
    transitions,
    extensions: { moore: mooreExt },
  };

  const validation = validateSmDocument(doc);
  if (!validation.valid) {
    throw new HarnessProgramError(
      "E_SM_VALIDATION",
      `Compiled .sm v0 failed validation: ${validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`,
      validation.errors.map((e) => ({ code: e.code, path: e.path, message: e.message })),
    );
  }
  return doc;
}

function scanXmlForForbiddenConstructs(xmlText: string): void {
  if (/<!DOCTYPE|<!ENTITY/i.test(xmlText)) {
    throw new HarnessProgramError("E_FORBIDDEN_EXEC", "XML DOCTYPE and ENTITY declarations are forbidden");
  }
  const root = parseXmlDocument(xmlText);
  const visit = (node: ReturnType<typeof parseXmlDocument>) => {
    const tagLocal = node.tag.includes(":") ? node.tag.slice(node.tag.indexOf(":") + 1) : node.tag;
    if (FORBIDDEN_COLANG_KEYWORDS.has(tagLocal.toLowerCase())) {
      throw new HarnessProgramError("E_FORBIDDEN_EXEC", `Forbidden executable XML element <${node.tag}>`);
    }
    for (const [attrName, attrVal] of Object.entries(node.attrs)) {
      if (attrName === "xmlns" || attrName.startsWith("xmlns:")) continue;
      const localAttr = attrName.includes(":") ? attrName.slice(attrName.indexOf(":") + 1) : attrName;
      if (FORBIDDEN_COLANG_KEYWORDS.has(localAttr.toLowerCase()) || isForbiddenKey(localAttr)) {
        throw new HarnessProgramError("E_FORBIDDEN_EXEC", `Forbidden executable XML attribute "${attrName}"`);
      }
      const trimmedVal = attrVal.trim();
      if (FORBIDDEN_SCHEME_RE.test(trimmedVal) || trimmedVal.startsWith("\\\\")) {
        throw new HarnessProgramError("E_FORBIDDEN_EXEC", `Forbidden URL/UNC value in XML attribute "${attrName}"`);
      }
      if ((localAttr === "action" || localAttr === "pauseAction") && FORBIDDEN_COLANG_KEYWORDS.has(trimmedVal.toLowerCase())) {
        throw new HarnessProgramError("E_FORBIDDEN_EXEC", `Forbidden executable action "${trimmedVal}" in SCXML`);
      }
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
}

function convertScxmlToSmDocument(xmlText: string): SmDocument {
  if (Buffer.byteLength(xmlText, "utf8") > MAX_SM_BYTES) {
    throw new HarnessProgramError("SIZE_LIMIT_EXCEEDED", `SCXML exceeds ${MAX_SM_BYTES} bytes`);
  }
  scanXmlForForbiddenConstructs(xmlText);
  const root = parseXmlDocument(xmlText);
  const mooreDef = parseScxml(xmlText);

  const threadId = (root.attrs["moore:thread"] ?? "default").trim() || "default";
  assertSafeToken(threadId, "moore:thread");
  const rawLinked = root.attrs["moore:linkedProjects"] ?? threadId;
  const linkedProjects = rawLinked
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => assertSafeRelativeProjectPath(p));

  const sessionId = (root.attrs["moore:session"] ?? `${mooreDef.name.replace(/[^A-Za-z0-9_-]/g, "-")}-orchestrator`).trim();
  assertSafeToken(sessionId, "moore:session");
  const primaryHarness = root.attrs["moore:harness"]
    ? resolveHarnessFamily(root.attrs["moore:harness"]!)
    : "claude";
  const targets = root.attrs["moore:targets"]
    ? root.attrs["moore:targets"]!
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => resolveHarnessFamily(t))
    : [primaryHarness];
  const stealth = root.attrs["moore:stealth"] === "true" || root.attrs["moore:stealth"] === "1";

  const subagents: ProgramSubagentSpec[] = [];
  if (root.attrs["moore:subagents"]) {
    // Format: "builder@1:slice_ready:claude,auditor@2:verify_ready:antigravity"
    for (const item of root.attrs["moore:subagents"]!.split(",").map((s) => s.trim()).filter(Boolean)) {
      const m = /^([A-Za-z0-9_.-]+)@([1-8]):([A-Za-z0-9_.:+-]+)(?::([A-Za-z0-9_.-]+))?$/.exec(item);
      if (!m) {
        throw new HarnessProgramError(
          "E_SYNTAX",
          `Invalid moore:subagents entry "${item}" (expected role@depth:trigger[:harness])`,
        );
      }
      const depth = Number(m[2]!);
      if (depth > 1 && !subagents.some((s) => s.depth === depth - 1)) {
        throw new HarnessProgramError("E_ORPHAN_SUBAGENT", `Orphan subagent "${m[1]}" at depth ${depth}`);
      }
      subagents.push({
        role: m[1]!,
        depth,
        trigger: m[3]!,
        ...(m[4] ? { harness: resolveHarnessFamily(m[4]) } : {}),
      });
    }
  }

  const quals: ProgramQualTarget[] = [];
  if (root.attrs["moore:quals"]) {
    for (const q of root.attrs["moore:quals"]!.split(",").map((s) => s.trim()).filter(Boolean)) {
      if (!VALID_QUAL_IDS.has(q)) {
        throw new HarnessProgramError("E_INVALID_QUAL", `Invalid moore:quals id "${q}"`);
      }
      const entry: ProgramQualTarget = { id: q as ProgramQualTarget["id"] };
      if (q === "cost" && root.attrs["moore:maxCostUsd"]) {
        entry.maxCostUsd = Number(root.attrs["moore:maxCostUsd"]);
      }
      if (q === "time-to-delivery" && root.attrs["moore:maxMs"]) {
        entry.maxMs = Number(root.attrs["moore:maxMs"]);
      }
      quals.push(entry);
    }
  }

  // Extract optional per-state costUsd / latencyMs from XML state nodes
  const xmlStateCosts = new Map<string, { costUsd?: number; latencyMs?: number }>();
  const walkStates = (node: ReturnType<typeof parseXmlDocument>) => {
    for (const ch of node.children) {
      const id = ch.attrs.id ? ch.attrs.id.trim().replace(/[^a-zA-Z0-9_\s-]/g, "").replace(/[\s-]+/g, "_").toUpperCase() : "";
      if (id) {
        const c = ch.attrs["moore:costUsd"] !== undefined ? Number(ch.attrs["moore:costUsd"]) : undefined;
        const l = ch.attrs["moore:latencyMs"] !== undefined ? Number(ch.attrs["moore:latencyMs"]) : undefined;
        if ((c !== undefined && Number.isFinite(c)) || (l !== undefined && Number.isFinite(l))) {
          xmlStateCosts.set(id, { costUsd: c, latencyMs: l });
        }
      }
      walkStates(ch);
    }
  };
  walkStates(root);

  const stateMeta: Record<string, Record<string, unknown>> = {};
  const smStates: SmState[] = mooreDef.states.map((st) => {
    for (const tool of st.breakpointTools) {
      assertValidBreakpointTool(tool, `breakpointTools on ${st.id}`);
    }
    const smKind = st.kind === "initial" ? "initial" : st.kind === "accept" ? "accept" : "normal";
    const extraCost = xmlStateCosts.get(st.id);
    if (st.kind !== smKind || st.breakpointTools.length > 0 || extraCost) {
      stateMeta[st.id] = {
        runtimeKind: st.kind,
        breakpointTools: st.breakpointTools,
        pauseAction: "pause",
        ...(extraCost?.costUsd !== undefined ? { costUsd: extraCost.costUsd } : {}),
        ...(extraCost?.latencyMs !== undefined ? { latencyMs: extraCost.latencyMs } : {}),
      };
    }
    return {
      id: st.id,
      kind: smKind,
      output: st.output || (smKind === "accept" ? "1" : "0"),
      ...(st.label ? { label: st.label } : {}),
      ...(st.description ? { description: st.description } : {}),
    };
  });

  const smTransitions: SmTransition[] = mooreDef.transitions.map((tr) => {
    let action: SmAction | undefined;
    if (tr.breakpoint || tr.action === "pause" || tr.action === "breakpoint") {
      action = "breakpoint";
    } else if (tr.action && (ACTION_VALUES as readonly string[]).includes(tr.action) && tr.action !== "none") {
      action = tr.action as SmAction;
    }
    return {
      from: tr.from,
      to: tr.to,
      event: tr.event,
      ...(action ? { action } : {}),
    };
  });

  const doc: SmDocument = {
    sm: SM_VERSION,
    name: mooreDef.name,
    machineKind: "moore",
    initialState: mooreDef.initialState,
    states: smStates,
    transitions: smTransitions,
    extensions: {
      moore: {
        thread: { id: threadId, linkedProjects: linkedProjects.length > 0 ? linkedProjects : [threadId] },
        session: {
          id: sessionId,
          depth: 0,
          isOrchestrator: true,
          harness: primaryHarness,
          stealth,
          subagents,
        },
        targets,
        ...(Object.keys(stateMeta).length > 0 ? { stateMeta } : {}),
        ...(quals.length > 0 ? { quals } : {}),
        c4: {
          context: primaryHarness,
          layer: 3,
          thread: threadId,
          session: sessionId,
        },
      },
    },
  };

  const validation = validateSmDocument(doc);
  if (!validation.valid) {
    throw new HarnessProgramError(
      "E_SM_VALIDATION",
      `SCXML lowered to invalid .sm v0: ${validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`,
      validation.errors.map((e) => ({ code: e.code, path: e.path, message: e.message })),
    );
  }
  return doc;
}

function parseProvenanceKv(provenance: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const seg of provenance.split(";").map((s) => s.trim()).filter(Boolean)) {
    const idx = seg.indexOf("=") !== -1 ? seg.indexOf("=") : seg.indexOf(":");
    if (idx <= 0) continue;
    const key = seg.slice(0, idx).trim();
    const val = seg.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

function extractTopologyAndDefinition(doc: SmDocument): {
  topology: ProgramTopology;
  definition: NormalizedStructuredDefinition;
} {
  const mooreExt = isPlainObject(doc.extensions?.moore) ? (doc.extensions!.moore as Record<string, unknown>) : {};
  const colangMeta = isPlainObject(mooreExt.meta) ? (mooreExt.meta as Record<string, unknown>) : {};
  const provKv = typeof colangMeta.provenance === "string" ? parseProvenanceKv(colangMeta.provenance) : {};

  // Validate thread (supports both extensions.moore.thread and Stage-1 Colang meta.provenance hints)
  const rawThread = isPlainObject(mooreExt.thread) ? mooreExt.thread : {};
  const threadId =
    typeof rawThread.id === "string" && rawThread.id.trim()
      ? rawThread.id.trim()
      : provKv.thread?.trim() || "default";
  assertSafeToken(threadId, "extensions.moore.thread.id");
  const rawLinked = Array.isArray(rawThread.linkedProjects)
    ? rawThread.linkedProjects
    : provKv.linked_projects
    ? provKv.linked_projects.split(",").map((s) => s.trim()).filter(Boolean)
    : [doc.name];
  const linkedProjects = rawLinked
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map((p) => assertSafeRelativeProjectPath(p));

  // Validate session (= Depth-0 Orchestrator)
  const rawSession = isPlainObject(mooreExt.session) ? mooreExt.session : {};
  if (rawSession.isOrchestrator === false || (rawSession.depth !== undefined && rawSession.depth !== 0)) {
    throw new HarnessProgramError(
      "E_SESSION_ORCHESTRATOR_REQUIRED",
      "Every Depth-0 Session in a Moore program must have depth: 0 and isOrchestrator: true",
    );
  }
  const sessionId =
    typeof rawSession.id === "string" && rawSession.id.trim()
      ? rawSession.id.trim()
      : provKv.session?.trim() || `${doc.name.replace(/[^A-Za-z0-9_-]/g, "-")}-orchestrator`;
  assertSafeToken(sessionId, "extensions.moore.session.id");

  const primaryHarness: TargetHarnessFamily =
    typeof rawSession.harness === "string"
      ? resolveHarnessFamily(rawSession.harness)
      : typeof colangMeta.harness_family === "string"
      ? resolveHarnessFamily(colangMeta.harness_family)
      : "opencode";
  const stealth = rawSession.stealth === true || provKv.stealth === "true" || provKv.stealth === "1";

  const subagents: ProgramSubagentSpec[] = [];
  if (Array.isArray(rawSession.subagents)) {
    for (const rawSub of rawSession.subagents) {
      if (!isPlainObject(rawSub)) continue;
      const role = typeof rawSub.role === "string" ? rawSub.role.trim() : "";
      const depth = Number(rawSub.depth ?? 1);
      const trigger = typeof rawSub.trigger === "string" ? rawSub.trigger.trim() : "advance";
      if (!role || !Number.isInteger(depth) || depth < 1 || depth > 8) {
        throw new HarnessProgramError("E_SYNTAX", `Invalid subagent entry in extensions.moore.session.subagents`);
      }
      assertSafeToken(role, "subagent.role");
      assertSafeToken(trigger, "subagent.trigger");
      if (depth > 1 && !subagents.some((s) => s.depth === depth - 1)) {
        throw new HarnessProgramError("E_ORPHAN_SUBAGENT", `Orphan subagent "${role}" at depth ${depth}`);
      }
      const subHarness = typeof rawSub.harness === "string" ? resolveHarnessFamily(rawSub.harness) : undefined;
      subagents.push({ role, depth, trigger, ...(subHarness ? { harness: subHarness } : {}) });
    }
  } else if (provKv.subagents) {
    for (const item of provKv.subagents.split(",").map((s) => s.trim()).filter(Boolean)) {
      const m = /^([A-Za-z0-9_.-]+)[@/]([1-8]):([A-Za-z0-9_.:+-]+)(?::([A-Za-z0-9_.-]+))?$/.exec(item);
      if (!m) {
        throw new HarnessProgramError("E_SYNTAX", `Invalid provenance subagents hint "${item}"`);
      }
      const depth = Number(m[2]!);
      if (depth > 1 && !subagents.some((s) => s.depth === depth - 1)) {
        throw new HarnessProgramError("E_ORPHAN_SUBAGENT", `Orphan subagent "${m[1]}" at depth ${depth}`);
      }
      subagents.push({
        role: m[1]!,
        depth,
        trigger: m[3]!,
        ...(m[4] ? { harness: resolveHarnessFamily(m[4]) } : {}),
      });
    }
  }

  const targets: TargetHarnessFamily[] = [];
  if (Array.isArray(mooreExt.targets)) {
    for (const t of mooreExt.targets) {
      if (typeof t === "string") {
        const fam = resolveHarnessFamily(t);
        if (!targets.includes(fam)) targets.push(fam);
      }
    }
  } else if (provKv.targets) {
    for (const t of provKv.targets.split(",").map((s) => s.trim()).filter(Boolean)) {
      const fam = resolveHarnessFamily(t);
      if (!targets.includes(fam)) targets.push(fam);
    }
  }
  if (!targets.includes(primaryHarness)) targets.unshift(primaryHarness);
  for (const sub of subagents) {
    if (sub.harness && !targets.includes(sub.harness)) targets.push(sub.harness);
  }

  const rawStateMeta = isPlainObject(mooreExt.stateMeta) ? mooreExt.stateMeta : {};
  const stateMeta: Record<string, ProgramStateCostMeta> = {};
  const toolGates: ProgramToolGate[] = [];

  const states: NormalizedStructuredState[] = doc.states.map((st) => {
    const meta = isPlainObject(rawStateMeta[st.id]) ? (rawStateMeta[st.id] as Record<string, unknown>) : {};
    const runtimeKindRaw =
      typeof meta.runtimeKind === "string"
        ? meta.runtimeKind
        : typeof meta.kind === "string"
        ? meta.kind
        : st.kind;
    const runtimeKind: StateKind = ["initial", "normal", "gate", "accept", "error"].includes(runtimeKindRaw)
      ? (runtimeKindRaw as StateKind)
      : st.kind;
    const tools = Array.isArray(meta.breakpointTools)
      ? meta.breakpointTools.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
    const pauseAction: "pause" | "deny" = meta.pauseAction === "deny" ? "deny" : "pause";
    for (const tool of tools) {
      assertValidBreakpointTool(tool, `stateMeta.${st.id}.breakpointTools`);
      toolGates.push({
        stateId: st.id,
        tool,
        action: pauseAction,
        reason: `Program ${doc.name} @ state ${st.id}`,
      });
    }
    const costUsd = typeof meta.costUsd === "number" && Number.isFinite(meta.costUsd) && meta.costUsd >= 0 ? meta.costUsd : 0.01;
    const latencyMs =
      typeof meta.latencyMs === "number" && Number.isFinite(meta.latencyMs) && meta.latencyMs >= 0 ? meta.latencyMs : 250;
    stateMeta[st.id] = {
      runtimeKind,
      breakpointTools: tools,
      pauseAction,
      costUsd,
      latencyMs,
    };
    return {
      id: st.id,
      label: st.label ?? st.id,
      kind: runtimeKind,
      output: st.output,
      description: st.description ?? `Automaton state ${st.id}`,
      breakpointTools: tools,
    };
  });

  const transitions: NormalizedStructuredTransition[] = doc.transitions.map((tr) => ({
    from: tr.from,
    to: tr.to,
    event: tr.event,
    ...(tr.action && tr.action !== "none" ? { action: tr.action } : {}),
    breakpoint: tr.action === "breakpoint",
  }));

  const quals: ProgramQualTarget[] = [];
  if (Array.isArray(mooreExt.quals)) {
    for (const q of mooreExt.quals) {
      if (!isPlainObject(q) || typeof q.id !== "string") continue;
      if (!VALID_QUAL_IDS.has(q.id)) {
        throw new HarnessProgramError("E_INVALID_QUAL", `Invalid qual id "${q.id}" in extensions.moore.quals`);
      }
      quals.push({
        id: q.id as ProgramQualTarget["id"],
        ...(typeof q.maxCostUsd === "number" ? { maxCostUsd: q.maxCostUsd } : {}),
        ...(typeof q.maxMs === "number" ? { maxMs: q.maxMs } : {}),
        ...(typeof q.minScore === "number" ? { minScore: q.minScore } : {}),
      });
    }
  } else if (typeof colangMeta.qual_target === "string" && VALID_QUAL_IDS.has(colangMeta.qual_target)) {
    const qId = colangMeta.qual_target as ProgramQualTarget["id"];
    quals.push({
      id: qId,
      ...(provKv.max_cost_usd !== undefined && Number.isFinite(Number(provKv.max_cost_usd))
        ? { maxCostUsd: Number(provKv.max_cost_usd) }
        : {}),
      ...(provKv.max_ms !== undefined && Number.isFinite(Number(provKv.max_ms))
        ? { maxMs: Number(provKv.max_ms) }
        : {}),
      ...(provKv.min_score !== undefined && Number.isFinite(Number(provKv.min_score))
        ? { minScore: Number(provKv.min_score) }
        : {}),
    });
  }
  if (quals.length === 0) {
    quals.push({ id: "objective-quality", minScore: 0.9 }, { id: "cost", maxCostUsd: 0.5 }, { id: "time-to-delivery", maxMs: 10_000 });
  }

  const rawC4 = isPlainObject(mooreExt.c4) ? mooreExt.c4 : {};
  const metaLayer = typeof colangMeta.c4_layer === "number" ? colangMeta.c4_layer : undefined;
  const c4 = {
    context: typeof rawC4.context === "string" ? rawC4.context : primaryHarness,
    layer:
      typeof rawC4.layer === "number" && rawC4.layer >= 1 && rawC4.layer <= 7
        ? rawC4.layer
        : metaLayer !== undefined && metaLayer >= 1 && metaLayer <= 7
        ? metaLayer
        : 3,
    thread: threadId,
    session: sessionId,
  };

  return {
    topology: {
      thread: { id: threadId, linkedProjects: linkedProjects.length > 0 ? linkedProjects : [doc.name] },
      session: {
        id: sessionId,
        depth: 0,
        isOrchestrator: true,
        harness: primaryHarness,
        stealth,
        subagents,
      },
      targets,
      toolGates,
      quals,
      stateMeta,
      c4,
    },
    definition: {
      name: doc.name,
      machineKind: "moore",
      initialState: doc.initialState,
      states,
      transitions,
    },
  };
}

export function parseHarnessProgram(
  source: string | Record<string, unknown>,
  format: ProgramFormat | "auto" = "auto",
  fileHint?: string,
): ParsedHarnessProgram {
  let resolvedFormat: ProgramFormat;
  let smDoc: SmDocument;

  if (typeof source !== "string") {
    resolvedFormat = "sm";
    const imported = importSmDocument(source);
    if (!imported.ok) {
      throw new HarnessProgramError(
        imported.errors[0]?.code ?? "INVALID_SM",
        imported.errors.map((e) => `${e.path}: ${e.message}`).join("; "),
        imported.errors.map((e) => ({ code: e.code, path: e.path, message: e.message })),
      );
    }
    smDoc = imported.document;
  } else {
    resolvedFormat = inferProgramFormat(source, format, fileHint);
    if (resolvedFormat === "sm") {
      const imported = importSmText(source);
      if (!imported.ok) {
        throw new HarnessProgramError(
          imported.errors[0]?.code ?? "INVALID_SM",
          imported.errors.map((e) => `${e.path}: ${e.message}`).join("; "),
          imported.errors.map((e) => ({ code: e.code, path: e.path, message: e.message })),
        );
      }
      smDoc = imported.document;
    } else if (resolvedFormat === "scxml") {
      try {
        smDoc = convertScxmlToSmDocument(source);
      } catch (err) {
        if (err instanceof HarnessProgramError) throw err;
        if (err instanceof ScxmlDefinitionError) {
          throw new HarnessProgramError(err.code, err.message);
        }
        throw new HarnessProgramError("INVALID_SCXML", err instanceof Error ? err.message : String(err));
      }
    } else {
      const hasStage2Extensions = /^\s*(?:thread\s+|session\s+|subagent\s+|targets\s+|@c4\(|@qual\()/m.test(source);
      if (!hasStage2Extensions) {
        const official = compileOfficialColangToSm(source);
        if (official.ok) {
          smDoc = official.document as unknown as SmDocument;
        } else {
          const first = official.errors[0]!;
          throw new HarnessProgramError(first.code, first.message, official.errors);
        }
      } else {
        smDoc = compileColangProgramToSm(source);
      }
    }
  }

  const { topology, definition } = extractTopologyAndDefinition(smDoc);
  const canonicalSm = canonicalSmText(smDoc);
  const identity = smIdentity(smDoc);
  const scxml = serializeScxml({
    format: "moore-scxml",
    version: "1.0",
    name: definition.name,
    machineKind: "moore",
    initialState: definition.initialState,
    states: definition.states.map((s) => ({
      id: s.id,
      kind: s.kind as StateKind,
      output: s.output,
      label: s.label,
      description: s.description,
      breakpointTools: [...s.breakpointTools],
    })),
    transitions: definition.transitions.map((t) => ({
      from: t.from,
      to: t.to,
      event: t.event,
      ...(t.guard ? { guard: t.guard } : {}),
      ...(t.action ? { action: t.action } : {}),
      ...(t.breakpoint ? { breakpoint: true } : {}),
    })),
  });

  return {
    format: resolvedFormat,
    name: smDoc.name,
    description: smDoc.description ?? `Portable Moore Automata program (${resolvedFormat.toUpperCase()})`,
    smDocument: smDoc,
    canonicalSm,
    identity,
    scxml,
    definition,
    topology,
  };
}

export function evaluateProgramQuals(
  program: ParsedHarnessProgram,
  frames: AutomatonStepFrame[] = [],
): ProgramQualEvaluation {
  const visitedStates =
    frames.length > 0
      ? [program.definition.initialState, ...frames.map((f) => f.toState)]
      : program.definition.states.map((s) => s.id);

  let totalCostUsd = 0;
  let totalLatencyMs = 0;
  for (const stateId of visitedStates) {
    const meta = program.topology.stateMeta[stateId];
    const ctxCost =
      frames.find((f) => f.toState === stateId && typeof f.contextJson?.costUsd === "number")
        ?.contextJson?.costUsd as number | undefined;
    const ctxMs =
      frames.find((f) => f.toState === stateId && typeof f.contextJson?.latencyMs === "number")
        ?.contextJson?.latencyMs as number | undefined;
    totalCostUsd += ctxCost !== undefined ? ctxCost : (meta?.costUsd ?? 0.01);
    totalLatencyMs += ctxMs !== undefined ? ctxMs : (meta?.latencyMs ?? 250);
  }
  totalCostUsd = Math.round(totalCostUsd * 10000) / 10000;
  totalLatencyMs = Math.round(totalLatencyMs);

  const lastStateId = visitedStates[visitedStates.length - 1] ?? program.definition.initialState;
  const lastState = program.definition.states.find((s) => s.id === lastStateId);
  const reachedAccept = lastState?.kind === "accept";
  const objectiveScore = frames.length === 0 ? 1.0 : reachedAccept ? 1.0 : lastState?.kind === "error" ? 0.35 : 0.85;

  const items: ProgramQualScoreItem[] = QUAL_CATALOG.map((qual) => {
    const declared = program.topology.quals.find((q) => q.id === qual.id);
    if (qual.id === "cost") {
      const bound = declared?.maxCostUsd ?? null;
      return {
        id: "cost",
        label: qual.label,
        direction: qual.direction,
        actualValue: totalCostUsd,
        budgetBound: bound,
        unit: "usd",
        withinBudget: bound === null ? true : totalCostUsd <= bound,
      };
    }
    if (qual.id === "time-to-delivery") {
      const bound = declared?.maxMs ?? null;
      return {
        id: "time-to-delivery",
        label: qual.label,
        direction: qual.direction,
        actualValue: totalLatencyMs,
        budgetBound: bound,
        unit: "ms",
        withinBudget: bound === null ? true : totalLatencyMs <= bound,
      };
    }
    const bound = declared?.minScore ?? null;
    return {
      id: "objective-quality",
      label: qual.label,
      direction: qual.direction,
      actualValue: objectiveScore,
      budgetBound: bound,
      unit: "score",
      withinBudget: bound === null ? true : objectiveScore >= bound,
    };
  });

  return {
    catalogIds: QUAL_CATALOG.map((q) => q.id),
    totalCostUsd,
    totalLatencyMs,
    objectiveScore,
    verdict: items.every((item) => item.withinBudget) ? "within_budget" : "threshold_exceeded",
    items,
  };
}

function stripJsoncComments(text: string): string {
  let out = "";
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        if (next !== undefined) out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function probeExistingWorkspaceConfigs(
  workspaceDir: string | undefined,
  targets: TargetHarnessFamily[],
): ExistingConfigProbe[] {
  if (!workspaceDir) return [];
  const root = path.resolve(workspaceDir);
  const candidates: Array<{ family: TargetHarnessFamily; rel: string }> = [
    { family: "opencode", rel: "opencode.jsonc" },
    { family: "opencode", rel: "opencode.json" },
    { family: "claude", rel: ".claude/settings.json" },
    { family: "codex", rel: ".codex/hooks.json" },
    { family: "codex", rel: ".codex/config.toml" },
    { family: "antigravity", rel: ".agents/hooks.json" },
  ];

  const probes: ExistingConfigProbe[] = [];
  for (const cand of candidates) {
    const abs = path.join(root, cand.rel);
    const exists = existsSync(abs);
    const targeted = targets.includes(cand.family);
    if (!exists && !targeted) continue;

    let hasComments = false;
    const existingPlugins: string[] = [];
    const existingMcpServers: string[] = [];
    const existingHookEvents: string[] = [];

    if (exists) {
      try {
        const raw = readFileSync(abs, "utf8");
        hasComments = /\/\/|\/\*|^\s*#/m.test(raw);
        if (cand.rel.endsWith(".toml")) {
          for (const m of raw.matchAll(/^\s*\[mcp_servers\.([A-Za-z0-9_.-]+)\]/gm)) {
            existingMcpServers.push(m[1]!);
          }
        } else {
          const parsed = JSON.parse(stripJsoncComments(raw)) as Record<string, unknown>;
          if (Array.isArray(parsed.plugin)) {
            existingPlugins.push(...parsed.plugin.filter((x): x is string => typeof x === "string"));
          }
          if (Array.isArray(parsed.plugins)) {
            existingPlugins.push(...parsed.plugins.filter((x): x is string => typeof x === "string"));
          }
          if (isPlainObject(parsed.enabledPlugins)) {
            existingPlugins.push(...Object.keys(parsed.enabledPlugins));
          }
          if (isPlainObject(parsed.mcp)) {
            existingMcpServers.push(...Object.keys(parsed.mcp));
          }
          if (isPlainObject(parsed.mcpServers)) {
            existingMcpServers.push(...Object.keys(parsed.mcpServers));
          }
          if (isPlainObject(parsed.hooks)) {
            existingHookEvents.push(...Object.keys(parsed.hooks));
          }
        }
      } catch {
        // Keep safe probe metadata even if user config has custom syntax
      }
    }

    probes.push({
      relativePath: cand.rel,
      absolutePath: abs,
      exists,
      hasComments,
      existingPlugins,
      existingMcpServers,
      existingHookEvents,
      plannedAction: !targeted
        ? "preserve-untouched"
        : exists
        ? cand.rel === "opencode.jsonc" && hasComments
          ? "preserve-untouched"
          : "backup-and-merge-additive"
        : cand.rel === "opencode.json"
        ? "preserve-untouched"
        : "create-additive",
    });
  }
  return probes;
}

function resolveRequestedTargets(
  program: ParsedHarnessProgram,
  targetOpt?: ProgramTargetOption | TargetHarnessFamily[],
): TargetHarnessFamily[] {
  if (Array.isArray(targetOpt) && targetOpt.length > 0) {
    return [...new Set(targetOpt.map((t) => resolveHarnessFamily(t)))];
  }
  if (typeof targetOpt === "string" && targetOpt !== "auto") {
    return [resolveHarnessFamily(targetOpt)];
  }
  return program.topology.targets.length > 0 ? [...program.topology.targets] : ["opencode"];
}

function translateToolForFamily(
  tool: string,
  family: TargetHarnessFamily,
): { matcher: string; dualMatcher: string; translated: boolean } {
  if (family === "antigravity") {
    const mapped = AGY_TOOL_MAP[tool];
    if (mapped) return { matcher: mapped, dualMatcher: `${tool}|${mapped}`, translated: true };
  }
  if (family === "opencode") {
    const mapped = OPENCODE_TOOL_MAP[tool];
    if (mapped) return { matcher: mapped, dualMatcher: `${tool}|${mapped}`, translated: true };
  }
  return { matcher: tool, dualMatcher: tool, translated: false };
}

function buildPlannedTarget(
  program: ParsedHarnessProgram,
  family: TargetHarnessFamily,
  stealthEnabled: boolean,
  repoRoot: string,
): PlannedHarnessTarget {
  const harnessId = FAMILY_DEFAULT_ADAPTER_ID[family];
  const adapter: HarnessDebugAdapter | null = getHarnessDebugAdapter(harnessId, repoRoot);
  const capSummary = capabilitySummaryForHarnessId(harnessId, true);
  const fallbacks: CapabilityFallbackNote[] = [];

  const threadId = program.topology.thread.id;
  const sessionId = program.topology.session.id;
  const orchestratorAutomatonName = `harness-session:${harnessId}:${threadId}/${sessionId}`;

  // Build hierarchical subagent chains (`:sub:parent:sub:child`)
  const depthStack: string[] = [];
  const subagentAutomatonNames = program.topology.session.subagents.map((sub) => {
    depthStack[sub.depth - 1] = sub.role;
    depthStack.length = sub.depth;
    const chain = depthStack.join(":sub:");
    return {
      role: sub.role,
      depth: sub.depth,
      trigger: sub.trigger,
      automatonName: `${orchestratorAutomatonName}:sub:${chain}`,
    };
  });

  const supportsSubagents = capSummary.coreObjects.includes("subagent") || family === "codex" || family === "antigravity";
  if (program.topology.session.subagents.length > 0 && !capSummary.coreObjects.includes("subagent")) {
    fallbacks.push({
      harnessFamily: family,
      harnessId,
      capability: "subagents",
      requested: `${program.topology.session.subagents.length} nested subagent(s)`,
      effective: "modeled-as-moore-child-automatons",
      note: `${harnessId} models subagent transitions inside Moore child automatons without requiring native nested subagent threads.`,
    });
  }

  const supportsGates = Boolean(adapter?.capabilities.gates);
  const translatedGates = program.topology.toolGates.map((gate) => {
    const tr = translateToolForFamily(gate.tool, family);
    if (tr.translated) {
      fallbacks.push({
        harnessFamily: family,
        harnessId,
        capability: "tool-translation",
        requested: gate.tool,
        effective: tr.matcher,
        note: `Translated canonical tool "${gate.tool}" to dual matcher "${tr.matcher}" for ${family}.`,
      });
    }
    return {
      stateId: gate.stateId,
      canonicalTool: gate.tool,
      nativeToolMatcher: tr.matcher,
      action: gate.action,
      reason: gate.reason,
    };
  });

  if (translatedGates.length > 0 && !supportsGates) {
    fallbacks.push({
      harnessFamily: family,
      harnessId,
      capability: "gates",
      requested: "PreToolUse blocking gate",
      effective: "observe-only-step",
      note: `${harnessId} does not expose a blocking pre-tool hook; transitions step in observe-only mode.`,
    });
  }
  if (stealthEnabled && translatedGates.length > 0) {
    fallbacks.push({
      harnessFamily: family,
      harnessId,
      capability: "stealth",
      requested: "pause/deny tool gate",
      effective: "stealth-fail-open-background",
      note: "Stealth mode active: gates record background breaks and immediately return {\"continue\":true}.",
    });
  }

  const bundledPluginMap: Record<TargetHarnessFamily, { source: string; stagedName: string }> = {
    antigravity: {
      source: "packages/debugger/plugins/agy-cdp-visual-debugger",
      stagedName: "moore-agy",
    },
    claude: {
      source: "packages/debugger/plugins/omc-hook-debugger",
      stagedName: "moore-harness-bridge",
    },
    codex: {
      source: "packages/debugger/plugins/codex-harness-starter",
      stagedName: "moore-codex",
    },
    opencode: {
      source: "packages/plugin",
      stagedName: "moore-opencode",
    },
  };

  return {
    family,
    harnessId,
    adapterTitle: adapter?.title ?? harnessId,
    bundledPluginSource: bundledPluginMap[family].source,
    stagedPluginDirName: bundledPluginMap[family].stagedName,
    orchestratorAutomatonName,
    subagentAutomatonNames,
    translatedGates,
    gatingMode: stealthEnabled ? "stealth-fail-open" : supportsGates ? "live-blocking" : "observe-only",
    capabilities: {
      steps: adapter?.capabilities.steps ?? true,
      gates: supportsGates,
      subagents: supportsSubagents,
      perSessionAutomaton: adapter?.capabilities.perSessionAutomaton ?? true,
    },
    fallbacks,
  };
}

export function planHarnessProgram(
  programOrSource: ParsedHarnessProgram | string | Record<string, unknown>,
  opts: PlanHarnessProgramOptions = {},
): HarnessProgramPlan {
  const program =
    typeof programOrSource === "string" || !("smDocument" in programOrSource)
      ? parseHarnessProgram(programOrSource as string | Record<string, unknown>, opts.format ?? "auto", opts.fileHint)
      : (programOrSource as ParsedHarnessProgram);

  const repoRoot = opts.repoRoot ?? DEBUGGER_REPO_ROOT;
  const stealthEnabled = opts.stealth !== undefined ? Boolean(opts.stealth) : program.topology.session.stealth;
  const requestedFamilies = resolveRequestedTargets(program, opts.target);
  const targets = requestedFamilies.map((fam) => buildPlannedTarget(program, fam, stealthEnabled, repoRoot));
  const existingConfigs = probeExistingWorkspaceConfigs(opts.workspaceDir, requestedFamilies);
  const plannedStagedPlugins = opts.workspaceDir
    ? targets.map((t) => `.moore/staged-plugins/${t.stagedPluginDirName}`)
    : [];

  return {
    ok: true,
    dryRun: true,
    program: {
      name: program.name,
      format: program.format,
      identity: program.identity,
      stateCount: program.definition.states.length,
      transitionCount: program.definition.transitions.length,
      initialState: program.definition.initialState,
    },
    stealth: {
      enabled: stealthEnabled,
      modeLabel: stealthEnabled ? "stealth-fail-open" : "live-blocking",
    },
    topology: program.topology,
    targets,
    pluginSafety: {
      workspaceDir: opts.workspaceDir ? path.resolve(opts.workspaceDir) : null,
      nonDestructiveGuarantee: true,
      diskModified: false,
      existingConfigs,
      plannedStagedPlugins,
    },
    qualEvaluation: evaluateProgramQuals(program, []),
  };
}

function buildSubagentDefinition(
  program: ParsedHarnessProgram,
  name: string,
  sub: ProgramSubagentSpec,
): NormalizedStructuredDefinition {
  return {
    name,
    machineKind: "moore",
    initialState: "IDLE",
    states: [
      {
        id: "IDLE",
        label: "Idle",
        kind: "initial",
        output: "0",
        description: `Waiting for trigger ${sub.trigger} on subagent ${sub.role} (depth ${sub.depth})`,
        breakpointTools: [],
      },
      {
        id: "RUNNING",
        label: `Running ${sub.role}`,
        kind: program.topology.toolGates.length > 0 ? "gate" : "normal",
        output: "active",
        description: `Subagent ${sub.role} executing under ${program.name}`,
        breakpointTools: program.topology.toolGates.map((g) => g.tool),
      },
      {
        id: "VERIFIED",
        label: "Verified",
        kind: "accept",
        output: "1",
        description: `Subagent ${sub.role} completed cleanly`,
        breakpointTools: [],
      },
    ],
    transitions: [
      { from: "IDLE", to: "RUNNING", event: sub.trigger, breakpoint: false },
      { from: "IDLE", to: "RUNNING", event: "start", breakpoint: false },
      { from: "RUNNING", to: "RUNNING", event: "tool", breakpoint: false },
      { from: "RUNNING", to: "VERIFIED", event: "complete", breakpoint: false },
      { from: "RUNNING", to: "IDLE", event: "idle", breakpoint: false },
    ],
  };
}

function writeUtf8NoBom(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, { encoding: "utf8" });
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathStrictlyInside(parentDir: string, candidatePath: string): boolean {
  const parentNorm = normalizePathForCompare(parentDir);
  const candNorm = normalizePathForCompare(candidatePath);
  const rel = path.relative(parentNorm, candNorm);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function assertSafeWorkspaceDir(workspaceDir: string): string {
  const root = path.resolve(workspaceDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new HarnessProgramError("E_WORKSPACE", `workspaceDir "${root}" must be an existing directory`);
  }
  let realRoot = root;
  try {
    realRoot = realpathSync(root);
  } catch {
    realRoot = root;
  }
  if (path.dirname(root) === root || path.dirname(realRoot) === realRoot) {
    throw new HarnessProgramError(
      "E_UNSAFE_WORKSPACE",
      `Refusing to stage harness configs directly in filesystem root ("${root}")`,
    );
  }

  const homeCandidates = new Set<string>([os.homedir()]);
  if (process.env.HOME) homeCandidates.add(process.env.HOME);
  if (process.env.USERPROFILE) homeCandidates.add(process.env.USERPROFILE);

  for (const rawHome of homeCandidates) {
    if (!rawHome) continue;
    let realHome = path.resolve(rawHome);
    try {
      if (existsSync(realHome)) realHome = realpathSync(realHome);
    } catch {}
    const normHome = normalizePathForCompare(realHome);
    const protectedDirs = [
      normHome,
      normalizePathForCompare(path.join(realHome, ".claude")),
      normalizePathForCompare(path.join(realHome, ".codex")),
      normalizePathForCompare(path.join(realHome, ".agents")),
      normalizePathForCompare(path.join(realHome, ".gemini")),
      normalizePathForCompare(path.join(realHome, ".config")),
      normalizePathForCompare(path.join(realHome, ".config", "opencode")),
    ];
    for (const checkPath of [normalizePathForCompare(root), normalizePathForCompare(realRoot)]) {
      if (protectedDirs.includes(checkPath)) {
        throw new HarnessProgramError(
          "E_UNSAFE_WORKSPACE",
          `Refusing to stage workspace configs directly inside home or global user config directory ("${root}"); pass an isolated project workspace subdirectory.`,
        );
      }
    }
  }
  return root;
}

export function ensureCodexFeaturesHooksToml(rawToml: string): { updated: string; changed: boolean } {
  const normalized = rawToml.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let featuresHeaderIdx = -1;
  let featuresEndIdx = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*\[features\]\s*(?:#.*)?$/.test(line)) {
      featuresHeaderIdx = i;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\s*\[[^\]]+\]/.test(lines[j]!)) {
          featuresEndIdx = j;
          break;
        }
      }
      break;
    }
  }

  if (featuresHeaderIdx === -1) {
    const suffix = normalized.trimEnd();
    const updated = suffix.length > 0 ? `${suffix}\n\n[features]\nhooks = true\n` : "[features]\nhooks = true\n";
    return { updated, changed: true };
  }

  for (let i = featuresHeaderIdx + 1; i < featuresEndIdx; i++) {
    const line = lines[i]!;
    const hooksMatch = /^(\s*hooks\s*=\s*)(true|false|[A-Za-z0-9_"'-]+)(\s*(?:#.*)?)$/.exec(line);
    if (hooksMatch) {
      if (hooksMatch[2] === "true") {
        return { updated: rawToml, changed: false };
      }
      lines[i] = `${hooksMatch[1]}true${hooksMatch[3] ?? ""}`;
      return { updated: lines.join("\n"), changed: true };
    }
  }

  lines.splice(featuresHeaderIdx + 1, 0, "hooks = true");
  return { updated: lines.join("\n"), changed: true };
}

function stageSelfContainedPluginsAndAdditiveConfigs(
  program: ParsedHarnessProgram,
  targets: PlannedHarnessTarget[],
  workspaceDir: string,
  repoRoot: string,
  stealthEnabled: boolean,
  debuggerBaseUrl: string,
): {
  backupDir: string;
  rollbackManifestPath: string;
  stagedPluginDirs: Record<string, string>;
  patchedFiles: string[];
  preservedExistingPlugins: string[];
} {
  const root = assertSafeWorkspaceDir(workspaceDir);

  const backupId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;
  const backupDir = path.join(root, ".moore", "backups", backupId);
  mkdirSync(backupDir, { recursive: true });

  const backedUpFiles: Array<{ relativePath: string; backupPath: string }> = [];
  const createdFiles: string[] = [];
  const stagedPluginDirs: Record<string, string> = {};
  const patchedFiles: string[] = [];
  const preservedExistingPlugins = new Set<string>();

  const backupIfExists = (relPath: string): boolean => {
    const abs = path.join(root, relPath);
    if (!existsSync(abs)) return false;
    const dst = path.join(backupDir, `${relPath}.bak`);
    mkdirSync(path.dirname(dst), { recursive: true });
    copyFileSync(abs, dst);
    backedUpFiles.push({ relativePath: relPath, backupPath: dst });
    return true;
  };

  const bridgeRealPath = path
    .join(repoRoot, "packages", "debugger", "debugger-service", "hooks", "harness-debug-bridge.mjs")
    .replace(/\\/g, "/");
  const c4McpRealPath = path
    .join(repoRoot, "packages", "debugger", "debugger-service", "hooks", "moore-c4-mcp.mjs")
    .replace(/\\/g, "/");
  const iconPngSrc = path.join(
    repoRoot,
    "packages",
    "debugger",
    "plugins",
    "omc-cdp-visual-debugger",
    ".claude-plugin",
    "icon.png",
  );
  const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect width="64" height="64" rx="12" fill="#F5F2EB" stroke="#824E19" stroke-width="1.5"/>
  <circle cx="32" cy="32" r="20" fill="#FAF8F4" stroke="#161513" stroke-width="1.75"/>
  <circle cx="32" cy="32" r="15" fill="none" stroke="#824E19" stroke-width="1.25" stroke-dasharray="3 2"/>
  <circle cx="32" cy="32" r="4" fill="#824E19"/>
</svg>\n`;

  const makeEntryBridgeScript = (defaultHarnessId: string) => `#!/usr/bin/env bun
process.env.DEBUGGER_BASE_URL = process.env.DEBUGGER_BASE_URL || ${JSON.stringify(debuggerBaseUrl)};
process.env.MOORE_HARNESS_ID = process.env.MOORE_HARNESS_ID || ${JSON.stringify(defaultHarnessId)};
${stealthEnabled ? 'process.env.MOORE_STEALTH = process.env.MOORE_STEALTH || "1";\n' : ""}await import(${JSON.stringify(bridgeRealPath)});
`;

  const makeEntryMcpScript = () => `#!/usr/bin/env bun
process.env.DEBUGGER_BASE_URL = process.env.DEBUGGER_BASE_URL || ${JSON.stringify(debuggerBaseUrl)};
await import(${JSON.stringify(c4McpRealPath)});
`;

  const mergeHookGroupAdditive = (
    existingHooksObj: Record<string, unknown>,
    eventName: string,
    command: string,
    matcher?: string,
  ) => {
    const currentList = Array.isArray(existingHooksObj[eventName]) ? [...(existingHooksObj[eventName] as unknown[])] : [];
    const alreadyPresent = JSON.stringify(currentList).includes("moore-hook-entry.mjs") || JSON.stringify(currentList).includes("harness-debug-bridge.mjs");
    if (!alreadyPresent) {
      const entry: Record<string, unknown> = {
        hooks: [{ type: "command", command }],
      };
      if (matcher) entry.matcher = matcher;
      currentList.push(entry);
    }
    existingHooksObj[eventName] = currentList;
  };

  for (const target of targets) {
    const stagedDir = path.join(root, ".moore", "staged-plugins", target.stagedPluginDirName);
    mkdirSync(stagedDir, { recursive: true });
    stagedPluginDirs[target.family] = stagedDir;

    const gateMatcher =
      target.translatedGates.length > 0
        ? [...new Set(target.translatedGates.map((g) => g.nativeToolMatcher))].join("|")
        : target.family === "antigravity"
        ? "run_command|write_file|edit_file"
        : "Bash|Edit|Write";
    const stealthFlag = stealthEnabled ? " --stealth" : "";

    if (target.family === "antigravity") {
      // Staged Antigravity plugin passing `agy plugin validate --strict` (0 errors, 0 warnings)
      writeUtf8NoBom(
        path.join(stagedDir, "plugin.json"),
        JSON.stringify(
          {
            name: "moore-agy",
            displayName: "Moore Automata Antigravity Bridge",
            version: "1.0.0",
            description: `Non-breaking Antigravity program adapter for ${program.name} (${program.identity.slice(0, 12)}).`,
            author: { name: "Agentic Resources" },
            license: "MIT",
            logo: "assets/logo.svg",
            keywords: ["moore-automata", "antigravity", "state-machine", "debugger"],
            skills: ["./skills"],
          },
          null,
          2,
        ) + "\n",
      );
      writeUtf8NoBom(path.join(stagedDir, "assets", "logo.svg"), logoSvg);
      writeUtf8NoBom(path.join(stagedDir, "scripts", "moore-hook-entry.mjs"), makeEntryBridgeScript("antigravity-tui"));
      writeUtf8NoBom(path.join(stagedDir, "scripts", "moore-c4-mcp-entry.mjs"), makeEntryMcpScript());
      writeUtf8NoBom(
        path.join(stagedDir, "mcp_config.json"),
        JSON.stringify(
          {
            mcpServers: {
              moore: {
                command: "bun",
                args: ["scripts/moore-c4-mcp-entry.mjs"],
              },
            },
          },
          null,
          2,
        ) + "\n",
      );
      writeUtf8NoBom(
        path.join(stagedDir, "hooks.json"),
        JSON.stringify(
          {
            "moore-program-lifecycle": {
              PreInvocation: [
                {
                  type: "command",
                  command: `bun scripts/moore-hook-entry.mjs --harness antigravity-tui${stealthFlag}`,
                  timeout: 15,
                },
              ],
              PreToolUse: [
                {
                  matcher: gateMatcher,
                  hooks: [
                    {
                      type: "command",
                      command: `bun scripts/moore-hook-entry.mjs --harness antigravity-tui --blocking --timeout 25000${stealthFlag}`,
                      timeout: 25,
                    },
                  ],
                },
              ],
              PostToolUse: [
                {
                  matcher: gateMatcher,
                  hooks: [
                    {
                      type: "command",
                      command: `bun scripts/moore-hook-entry.mjs --harness antigravity-tui${stealthFlag}`,
                      timeout: 15,
                    },
                  ],
                },
              ],
              Stop: [
                {
                  type: "command",
                  command: `bun scripts/moore-hook-entry.mjs --harness antigravity-tui${stealthFlag}`,
                  timeout: 15,
                },
              ],
            },
          },
          null,
          2,
        ) + "\n",
      );
      writeUtf8NoBom(
        path.join(stagedDir, "skills", "moore-program", "SKILL.md"),
        `---\nname: moore-program\ndescription: Inspect and drive loaded Moore Automata program ${program.name}.\n---\n\n# Moore Program (${program.name})\n\nLoaded identity: \`${program.identity}\`.\n`,
      );
      writeUtf8NoBom(
        path.join(stagedDir, "README.md"),
        `# Moore Automata Antigravity Staged Plugin (${program.name})\n\nStaged non-destructively for program \`${program.name}\` (\`${program.identity}\`).\n`,
      );

      // Additive .agents/hooks.json merge
      const relHooks = ".agents/hooks.json";
      const absHooks = path.join(root, relHooks);
      const existed = backupIfExists(relHooks);
      let hooksDoc: Record<string, unknown> = {};
      if (existed) {
        try {
          const parsed = JSON.parse(stripJsoncComments(readFileSync(absHooks, "utf8")));
          if (!isPlainObject(parsed)) {
            patchedFiles.push(`${relHooks} (preserved-untouched)`);
            continue;
          }
          hooksDoc = parsed;
          for (const k of Object.keys(parsed)) preservedExistingPlugins.add(`agents-hook:${k}`);
        } catch {
          // If custom non-JSON syntax exists, do not overwrite! Leave untouched.
          patchedFiles.push(`${relHooks} (preserved-untouched)`);
          continue;
        }
      } else {
        createdFiles.push(relHooks);
      }
      const entryScriptPosix = path.join(stagedDir, "scripts", "moore-hook-entry.mjs").replace(/\\/g, "/");
      if (!Object.hasOwn(hooksDoc, "moore-automata-program")) {
        hooksDoc["moore-automata-program"] = {
          PreInvocation: [{ type: "command", command: `bun "${entryScriptPosix}" --harness antigravity-tui${stealthFlag}`, timeout: 15 }],
          PreToolUse: [
            {
              matcher: gateMatcher,
              hooks: [
                {
                  type: "command",
                  command: `bun "${entryScriptPosix}" --harness antigravity-tui --blocking --timeout 25000${stealthFlag}`,
                  timeout: 25,
                },
              ],
            },
          ],
          Stop: [{ type: "command", command: `bun "${entryScriptPosix}" --harness antigravity-tui${stealthFlag}`, timeout: 15 }],
        };
      }
      writeUtf8NoBom(absHooks, JSON.stringify(hooksDoc, null, 2) + "\n");
      patchedFiles.push(relHooks);
    }

    if (target.family === "claude") {
      // Staged Claude Code plugin passing `claude plugin validate --strict` (0 errors, 0 warnings)
      writeUtf8NoBom(
        path.join(stagedDir, ".claude-plugin", "plugin.json"),
        JSON.stringify(
          {
            name: "moore-harness-bridge",
            version: "1.0.0",
            description: `Moore Automata portable state-machine harness bridge for ${program.name} with non-breaking lifecycle stepping and PreToolUse gates.`,
            author: { name: "Agentic Resources" },
            license: "MIT",
          },
          null,
          2,
        ) + "\n",
      );
      if (existsSync(iconPngSrc)) {
        copyFileSync(iconPngSrc, path.join(stagedDir, ".claude-plugin", "icon.png"));
      }
      writeUtf8NoBom(path.join(stagedDir, "hooks", "moore-hook-entry.mjs"), makeEntryBridgeScript("claude-code-tui"));
      writeUtf8NoBom(
        path.join(stagedDir, "hooks", "hooks.json"),
        JSON.stringify(
          {
            hooks: {
              SessionStart: [
                {
                  hooks: [
                    {
                      type: "command",
                      command: `bun "\${CLAUDE_PLUGIN_ROOT}/hooks/moore-hook-entry.mjs" --harness claude-code-tui${stealthFlag}`,
                    },
                  ],
                },
              ],
              UserPromptSubmit: [
                {
                  hooks: [
                    {
                      type: "command",
                      command: `bun "\${CLAUDE_PLUGIN_ROOT}/hooks/moore-hook-entry.mjs" --harness claude-code-tui${stealthFlag}`,
                    },
                  ],
                },
              ],
              PreToolUse: [
                {
                  matcher: gateMatcher,
                  hooks: [
                    {
                      type: "command",
                      command: `bun "\${CLAUDE_PLUGIN_ROOT}/hooks/moore-hook-entry.mjs" --harness claude-code-tui --blocking --timeout 25000${stealthFlag}`,
                    },
                  ],
                },
              ],
              PostToolUse: [
                {
                  hooks: [
                    {
                      type: "command",
                      command: `bun "\${CLAUDE_PLUGIN_ROOT}/hooks/moore-hook-entry.mjs" --harness claude-code-tui${stealthFlag}`,
                    },
                  ],
                },
              ],
              SubagentStart: [
                {
                  hooks: [
                    {
                      type: "command",
                      command: `bun "\${CLAUDE_PLUGIN_ROOT}/hooks/moore-hook-entry.mjs" --harness claude-code-tui${stealthFlag}`,
                    },
                  ],
                },
              ],
              SubagentStop: [
                {
                  hooks: [
                    {
                      type: "command",
                      command: `bun "\${CLAUDE_PLUGIN_ROOT}/hooks/moore-hook-entry.mjs" --harness claude-code-tui${stealthFlag}`,
                    },
                  ],
                },
              ],
              Stop: [
                {
                  hooks: [
                    {
                      type: "command",
                      command: `bun "\${CLAUDE_PLUGIN_ROOT}/hooks/moore-hook-entry.mjs" --harness claude-code-tui${stealthFlag}`,
                    },
                  ],
                },
              ],
            },
          },
          null,
          2,
        ) + "\n",
      );
      writeUtf8NoBom(
        path.join(stagedDir, "README.md"),
        `# Moore Automata Harness Bridge (${program.name})\n\nPortable non-breaking Moore Automata state-machine bridge that connects Claude Code lifecycle events, subagent spawns, and PreToolUse breakpoint gates to the local Moore Automata debugger server on loopback without mutating existing user plugins or sending external telemetry.\n\n/plugin install moore-harness-bridge --marketplace Agentic-Resources/moore-automata\n`,
      );

      // Additive .claude/settings.json merge preserving all existing keys/plugins/hooks
      const relSettings = ".claude/settings.json";
      const absSettings = path.join(root, relSettings);
      const existed = backupIfExists(relSettings);
      let settingsDoc: Record<string, unknown> = {};
      if (existed) {
        try {
          const parsed = JSON.parse(stripJsoncComments(readFileSync(absSettings, "utf8")));
          if (!isPlainObject(parsed)) {
            patchedFiles.push(`${relSettings} (preserved-untouched)`);
            continue;
          }
          settingsDoc = parsed;
          if (isPlainObject(parsed.enabledPlugins)) {
            for (const k of Object.keys(parsed.enabledPlugins)) preservedExistingPlugins.add(`claude-plugin:${k}`);
          }
          if (isPlainObject(parsed.mcpServers)) {
            for (const k of Object.keys(parsed.mcpServers)) preservedExistingPlugins.add(`claude-mcp:${k}`);
          }
        } catch {
          patchedFiles.push(`${relSettings} (preserved-untouched)`);
          continue;
        }
      } else {
        createdFiles.push(relSettings);
      }
      const hooksObj = isPlainObject(settingsDoc.hooks) ? { ...settingsDoc.hooks } : {};
      const entryScriptPosix = path.join(stagedDir, "hooks", "moore-hook-entry.mjs").replace(/\\/g, "/");
      mergeHookGroupAdditive(hooksObj, "SessionStart", `bun "${entryScriptPosix}" --harness claude-code-tui${stealthFlag}`);
      mergeHookGroupAdditive(hooksObj, "UserPromptSubmit", `bun "${entryScriptPosix}" --harness claude-code-tui${stealthFlag}`);
      mergeHookGroupAdditive(
        hooksObj,
        "PreToolUse",
        `bun "${entryScriptPosix}" --harness claude-code-tui --blocking --timeout 25000${stealthFlag}`,
        gateMatcher,
      );
      mergeHookGroupAdditive(hooksObj, "PostToolUse", `bun "${entryScriptPosix}" --harness claude-code-tui${stealthFlag}`);
      mergeHookGroupAdditive(hooksObj, "Stop", `bun "${entryScriptPosix}" --harness claude-code-tui${stealthFlag}`);
      settingsDoc.hooks = hooksObj;
      writeUtf8NoBom(absSettings, JSON.stringify(settingsDoc, null, 2) + "\n");
      patchedFiles.push(relSettings);
    }

    if (target.family === "codex") {
      writeUtf8NoBom(
        path.join(stagedDir, "plugin.json"),
        JSON.stringify(
          {
            name: "moore-codex",
            displayName: "Moore Automata Codex Starter",
            version: "1.0.0",
            description: `Non-breaking Codex starter adapter for ${program.name}.`,
            author: { name: "Agentic Resources" },
            license: "MIT",
            logo: "assets/logo.svg",
            keywords: ["moore-automata", "codex", "state-machine"],
            skills: ["./skills"],
          },
          null,
          2,
        ) + "\n",
      );
      writeUtf8NoBom(path.join(stagedDir, "assets", "logo.svg"), logoSvg);
      writeUtf8NoBom(path.join(stagedDir, "scripts", "moore-hook-entry.mjs"), makeEntryBridgeScript("codex-tui"));
      writeUtf8NoBom(path.join(stagedDir, "scripts", "moore-c4-mcp-entry.mjs"), makeEntryMcpScript());
      writeUtf8NoBom(
        path.join(stagedDir, "mcp_config.json"),
        JSON.stringify({ mcpServers: { moore: { command: "bun", args: ["scripts/moore-c4-mcp-entry.mjs"] } } }, null, 2) + "\n",
      );
      writeUtf8NoBom(
        path.join(stagedDir, "skills", "moore-codex-program", "SKILL.md"),
        `---\nname: moore-codex-program\ndescription: Drive loaded Moore Automata program ${program.name} in Codex.\n---\n\n# Moore Codex Program (${program.name})\n`,
      );

      // Additive .codex/hooks.json merge
      const relCodexHooks = ".codex/hooks.json";
      const absCodexHooks = path.join(root, relCodexHooks);
      const existedHooks = backupIfExists(relCodexHooks);
      let codexHooksDoc: Record<string, unknown> | null = {};
      if (existedHooks) {
        try {
          const parsed = JSON.parse(stripJsoncComments(readFileSync(absCodexHooks, "utf8")));
          if (!isPlainObject(parsed)) {
            patchedFiles.push(`${relCodexHooks} (preserved-untouched)`);
            codexHooksDoc = null;
          } else {
            codexHooksDoc = parsed;
            if (isPlainObject(parsed.hooks)) {
              for (const k of Object.keys(parsed.hooks)) preservedExistingPlugins.add(`codex-hook:${k}`);
            }
          }
        } catch {
          // Preserve existing user .codex/hooks.json untouched if non-standard syntax fails to parse
          patchedFiles.push(`${relCodexHooks} (preserved-untouched)`);
          codexHooksDoc = null;
        }
      } else {
        createdFiles.push(relCodexHooks);
      }
      if (codexHooksDoc !== null) {
        const hooksObj = isPlainObject(codexHooksDoc.hooks) ? { ...codexHooksDoc.hooks } : {};
        const entryScriptPosix = path.join(stagedDir, "scripts", "moore-hook-entry.mjs").replace(/\\/g, "/");
        mergeHookGroupAdditive(hooksObj, "SessionStart", `bun "${entryScriptPosix}" --harness codex-tui${stealthFlag}`);
        mergeHookGroupAdditive(hooksObj, "UserPromptSubmit", `bun "${entryScriptPosix}" --harness codex-tui${stealthFlag}`);
        mergeHookGroupAdditive(
          hooksObj,
          "PreToolUse",
          `bun "${entryScriptPosix}" --harness codex-tui --blocking --timeout 25000${stealthFlag}`,
          gateMatcher,
        );
        mergeHookGroupAdditive(hooksObj, "PostToolUse", `bun "${entryScriptPosix}" --harness codex-tui${stealthFlag}`);
        mergeHookGroupAdditive(hooksObj, "Stop", `bun "${entryScriptPosix}" --harness codex-tui${stealthFlag}`);
        codexHooksDoc.hooks = hooksObj;
        writeUtf8NoBom(absCodexHooks, JSON.stringify(codexHooksDoc, null, 2) + "\n");
        patchedFiles.push(relCodexHooks);
      }

      // Additive .codex/config.toml merge (preserve comments and existing TOML sections, replace hooks=false in-place!)
      const relToml = ".codex/config.toml";
      const absToml = path.join(root, relToml);
      const existedToml = backupIfExists(relToml);
      if (existedToml) {
        const rawToml = readFileSync(absToml, "utf8");
        for (const m of rawToml.matchAll(/^\s*\[mcp_servers\.([A-Za-z0-9_.-]+)\]/gm)) {
          preservedExistingPlugins.add(`codex-mcp:${m[1]}`);
        }
        const tomlResult = ensureCodexFeaturesHooksToml(rawToml);
        if (tomlResult.changed) {
          writeUtf8NoBom(absToml, tomlResult.updated);
          patchedFiles.push(relToml);
        }
      } else {
        createdFiles.push(relToml);
        writeUtf8NoBom(absToml, "# Additive Moore Automata Codex starter flag\n[features]\nhooks = true\n");
        patchedFiles.push(relToml);
      }
    }

    if (target.family === "opencode") {
      // Never clobber or strip comments in opencode.jsonc!
      const relJsonc = "opencode.jsonc";
      const absJsonc = path.join(root, relJsonc);
      if (existsSync(absJsonc)) {
        try {
          const parsed = JSON.parse(stripJsoncComments(readFileSync(absJsonc, "utf8")));
          if (isPlainObject(parsed)) {
            const pList = Array.isArray(parsed.plugin) ? parsed.plugin : Array.isArray(parsed.plugins) ? parsed.plugins : [];
            for (const p of pList) {
              if (typeof p === "string") preservedExistingPlugins.add(`opencode-plugin:${p}`);
            }
            if (isPlainObject(parsed.mcp)) {
              for (const k of Object.keys(parsed.mcp)) preservedExistingPlugins.add(`opencode-mcp:${k}`);
            }
          }
        } catch {}
      }
      writeUtf8NoBom(
        path.join(stagedDir, "program-manifest.json"),
        JSON.stringify(
          {
            programName: program.name,
            identity: program.identity,
            orchestratorAutomatonName: target.orchestratorAutomatonName,
            subagents: target.subagentAutomatonNames,
            debuggerBaseUrl,
            stealth: stealthEnabled,
          },
          null,
          2,
        ) + "\n",
      );
    }
  }

  const rollbackRecord: PluginRollbackRecord = {
    schema: 1,
    backupId,
    createdAt: new Date().toISOString(),
    workspaceDir: root,
    programName: program.name,
    programIdentity: program.identity,
    backedUpFiles,
    createdFiles,
    stagedPluginDirs: Object.values(stagedPluginDirs),
  };
  const rollbackManifestPath = path.join(backupDir, "rollback.json");
  writeUtf8NoBom(rollbackManifestPath, JSON.stringify(rollbackRecord, null, 2) + "\n");

  return {
    backupDir,
    rollbackManifestPath,
    stagedPluginDirs,
    patchedFiles,
    preservedExistingPlugins: [...preservedExistingPlugins],
  };
}

export function rollbackHarnessProgramPlugins(rollbackManifestPath: string): {
  ok: true;
  restoredFiles: string[];
  removedCreatedFiles: string[];
} {
  const raw = readFileSync(rollbackManifestPath, "utf8");
  const manifest = JSON.parse(raw) as PluginRollbackRecord;
  if (!manifest || typeof manifest !== "object" || typeof manifest.workspaceDir !== "string" || !manifest.workspaceDir.trim()) {
    throw new HarnessProgramError("E_UNSAFE_ROLLBACK_PATH", "Rollback manifest is missing a valid workspaceDir");
  }
  const wsRoot = assertSafeWorkspaceDir(manifest.workspaceDir);
  const backupsRoot = path.join(wsRoot, ".moore", "backups");
  const stagedRoot = path.join(wsRoot, ".moore", "staged-plugins");

  // Validate all paths strictly inside workspace containment boundaries BEFORE mutating disk
  for (const entry of manifest.backedUpFiles ?? []) {
    const targetAbs = path.resolve(wsRoot, entry.relativePath);
    const backupAbs = path.resolve(entry.backupPath);
    if (!isPathStrictlyInside(wsRoot, targetAbs) || !isPathStrictlyInside(backupsRoot, backupAbs)) {
      throw new HarnessProgramError(
        "E_UNSAFE_ROLLBACK_PATH",
        `Rollback path escapes workspace containment boundary: "${entry.relativePath}" / "${entry.backupPath}"`,
      );
    }
  }
  for (const rel of manifest.createdFiles ?? []) {
    const targetAbs = path.resolve(wsRoot, rel);
    if (!isPathStrictlyInside(wsRoot, targetAbs)) {
      throw new HarnessProgramError(
        "E_UNSAFE_ROLLBACK_PATH",
        `Rollback createdFile path escapes workspace containment boundary: "${rel}"`,
      );
    }
  }
  for (const dir of manifest.stagedPluginDirs ?? []) {
    const resolvedDir = path.resolve(dir);
    if (!isPathStrictlyInside(stagedRoot, resolvedDir)) {
      throw new HarnessProgramError(
        "E_UNSAFE_ROLLBACK_PATH",
        `Rollback stagedPluginDir escapes .moore/staged-plugins containment boundary: "${dir}"`,
      );
    }
  }

  const restoredFiles: string[] = [];
  const removedCreatedFiles: string[] = [];

  for (const entry of manifest.backedUpFiles ?? []) {
    const targetAbs = path.resolve(wsRoot, entry.relativePath);
    const backupAbs = path.resolve(entry.backupPath);
    if (existsSync(backupAbs)) {
      mkdirSync(path.dirname(targetAbs), { recursive: true });
      copyFileSync(backupAbs, targetAbs);
      restoredFiles.push(entry.relativePath);
    }
  }
  for (const rel of manifest.createdFiles ?? []) {
    const targetAbs = path.resolve(wsRoot, rel);
    if (existsSync(targetAbs)) {
      rmSync(targetAbs, { force: true });
      removedCreatedFiles.push(rel);
    }
  }
  for (const dir of manifest.stagedPluginDirs ?? []) {
    const resolvedDir = path.resolve(dir);
    if (existsSync(resolvedDir)) {
      rmSync(resolvedDir, { recursive: true, force: true });
    }
  }
  return { ok: true, restoredFiles, removedCreatedFiles };
}

export function applyHarnessProgram(
  programOrSource: ParsedHarnessProgram | string | Record<string, unknown>,
  opts: ApplyHarnessProgramOptions,
): AppliedHarnessProgramResult {
  const program =
    typeof programOrSource === "string" || !("smDocument" in programOrSource)
      ? parseHarnessProgram(programOrSource as string | Record<string, unknown>, opts.format ?? "auto", opts.fileHint)
      : (programOrSource as ParsedHarnessProgram);

  const plan = planHarnessProgram(program, opts);

  if (opts.stealth !== undefined || program.topology.session.stealth) {
    opts.store.setStealthMode(plan.stealth.enabled);
  }
  const stealthState = opts.store.getStealthMode();

  // 1. Spawn per-harness Depth 1..N Subagent automatons + Depth-0 Orchestrator Session automatons FIRST
  const orchestratorAutomatons: AppliedHarnessProgramResult["spawned"]["orchestratorAutomatons"] = [];
  const subagentAutomatons: AppliedHarnessProgramResult["spawned"]["subagentAutomatons"] = [];

  for (const target of plan.targets) {
    for (const subPlanned of target.subagentAutomatonNames) {
      const subSpec = program.topology.session.subagents.find(
        (s) => s.role === subPlanned.role && s.depth === subPlanned.depth,
      )!;
      const subDef = buildSubagentDefinition(program, subPlanned.automatonName, subSpec);
      const existingSub = opts.store.getAutomatonByName(subPlanned.automatonName);
      const subAut = existingSub
        ? opts.store.redefineAutomaton(existingSub.automatonId, subDef)?.automaton ??
          opts.store.compileStructuredAndSave(subDef)
        : opts.store.compileStructuredAndSave(subDef);
      subagentAutomatons.push({
        family: target.family,
        harnessId: target.harnessId,
        role: subPlanned.role,
        depth: subPlanned.depth,
        trigger: subPlanned.trigger,
        automaton: subAut,
      });
    }

    const existingOrch = opts.store.getAutomatonByName(target.orchestratorAutomatonName);
    const orchDef: NormalizedStructuredDefinition = {
      ...program.definition,
      name: target.orchestratorAutomatonName,
    };
    const orchAut = existingOrch
      ? opts.store.redefineAutomaton(existingOrch.automatonId, orchDef)?.automaton ??
        opts.store.compileStructuredAndSave(orchDef)
      : opts.store.compileStructuredAndSave(orchDef);
    orchestratorAutomatons.push({
      family: target.family,
      harnessId: target.harnessId,
      automaton: orchAut,
    });
  }

  // 2. Compile primary program automaton LAST so it always sits at store.listAutomatons()[0] (active UI canvas & `cli.ts step`)
  const primaryAutomaton = opts.store.compileStructuredAndSave(program.definition);

  // 3. Register allowed `/breakpoint` pause/deny rules (NEVER mutate!)
  const sourceTag = `program:${createHash("sha256").update(program.identity).digest("hex").slice(0, 10)}`;
  opts.stepDebugger.clearRules(sourceTag);
  const breakpointRules: BreakpointRule[] = [];
  const seenPatterns = new Set<string>();

  for (const target of plan.targets) {
    for (const gate of target.translatedGates) {
      const alts = [gate.canonicalTool, ...gate.nativeToolMatcher.split("|")]
        .map((tok) => tok.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .filter(Boolean);
      const uniqAlts = [...new Set(alts)];
      const toolPattern = uniqAlts.length === 1 ? `^${uniqAlts[0]}$` : `^(?:${uniqAlts.join("|")})$`;
      const dedupKey = `${toolPattern}::${gate.action}::${gate.stateId}`;
      if (seenPatterns.has(dedupKey)) continue;
      seenPatterns.add(dedupKey);
      const rule = opts.stepDebugger.addRule({
        toolPattern,
        action: gate.action,
        reason: gate.reason,
        enabled: true,
        source: sourceTag,
      });
      breakpointRules.push(rule);
    }
  }

  // 4. Optional explicit `--apply` non-destructive plugin/hook staging
  let pluginStaging: AppliedHarnessProgramResult["pluginStaging"] = {
    staged: false,
    backupDir: null,
    rollbackManifestPath: null,
    stagedPluginDirs: {},
    patchedFiles: [],
    preservedExistingPlugins: plan.pluginSafety.existingConfigs.flatMap((c) => [
      ...c.existingPlugins,
      ...c.existingMcpServers,
    ]),
  };

  if (opts.applyPlugins === true) {
    if (!opts.workspaceDir) {
      throw new HarnessProgramError(
        "E_WORKSPACE_REQUIRED",
        "workspaceDir is required when applyPlugins (--apply) is enabled so global user configs are never implicitly modified",
      );
    }
    const staged = stageSelfContainedPluginsAndAdditiveConfigs(
      program,
      plan.targets,
      opts.workspaceDir,
      opts.repoRoot ?? DEBUGGER_REPO_ROOT,
      plan.stealth.enabled,
      opts.debuggerBaseUrl ?? "http://127.0.0.1:4129",
    );
    pluginStaging = {
      staged: true,
      ...staged,
    };
  }

  const qualEvaluation = evaluateProgramQuals(program, []);
  opts.store.setDebuggerSetting(`program:${program.identity.slice(0, 16)}`, {
    name: program.name,
    format: program.format,
    identity: program.identity,
    primaryAutomatonId: primaryAutomaton.automatonId,
    targets: plan.targets.map((t) => t.family),
    stealth: stealthState.enabled,
    appliedPlugins: pluginStaging.staged,
    loadedAt: new Date().toISOString(),
  });

  const { dryRun: _discard, ...planWithoutDryRun } = plan;
  return {
    ok: true,
    dryRun: false,
    appliedPlugins: pluginStaging.staged,
    plan: planWithoutDryRun,
    spawned: {
      primaryAutomaton,
      orchestratorAutomatons,
      subagentAutomatons,
      breakpointRules,
    },
    stealth: stealthState,
    pluginStaging,
    qualEvaluation,
  };
}
