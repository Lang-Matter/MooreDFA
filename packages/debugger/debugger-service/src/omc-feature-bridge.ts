import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface OmcSubsystemEntry {
  name: string;
  fileCount: number;
  sampleFiles: string[];
  category: "orchestration" | "execution" | "observability" | "interop" | "platform";
  debuggerIntegration: string;
  supported: boolean;
}

export interface OmcWorkflowPreset {
  id: string;
  name: string;
  omcSubsystem: string;
  description: string;
  naturalLanguage: string;
}

export interface OmcFullCatalog {
  omcVersion: string;
  omcRoot: string;
  subsystemsTotal: number;
  subsystemsSupported: number;
  coveragePct: number;
  totalSourceFiles: number;
  skillsDiscovered: string[];
  agentModulesDiscovered: string[];
  hookModulesDiscovered: string[];
  subsystems: OmcSubsystemEntry[];
  presets: OmcWorkflowPreset[];
  liveOmcStateFiles: string[];
  scannedAt: string;
}

const SUBSYSTEM_META: Record<
  string,
  { category: OmcSubsystemEntry["category"]; integration: string }
> = {
  agents: { category: "execution", integration: "Agent registry, model-tier routing & role breakpoint profiles" },
  team: { category: "orchestration", integration: "runtime-v2 stage graph, worker slots, task & mailbox inspector" },
  ralphthon: { category: "orchestration", integration: "PRD story state machine & deep-interview gate preset" },
  factory: { category: "orchestration", integration: "map-frontier/ingest/run DAG state machine + watchdog audit" },
  hooks: { category: "observability", integration: "Live child-process hook dry-runner, latency profiler & Mod audit" },
  hud: { category: "observability", integration: "Live statusline telemetry & state indicator strip" },
  interop: { category: "interop", integration: "OMC <-> OMX shared-state.ts & .omx/state/team/ v2 bridge" },
  "goal-workflows": { category: "orchestration", integration: "Long-running /goal checkpoint & continuation state graphs" },
  ultragoal: { category: "orchestration", integration: "Multi-stage persistent verification & Ralph stop-gate control" },
  workflow: { category: "orchestration", integration: "Declarative stage-transition automaton compilation" },
  skills: { category: "execution", integration: "Skill discovery, routing inspection & NL trigger mapping" },
  mcp: { category: "interop", integration: "Stdio MCP tool inspection, schema audit & live JSON-RPC proxy" },
  notifications: { category: "observability", integration: "Event & breakpoint notification span routing" },
  openclaw: { category: "interop", integration: "External channel & gateway adapter inspection" },
  planning: { category: "orchestration", integration: "Plan/charter freezing & spec-lock transition guards" },
  providers: { category: "platform", integration: "Provider routing & Claude-first / port-at-boundary translation" },
  graph: { category: "observability", integration: "Windows-safe dependency graph replacement & cycle inspection" },
  cli: { category: "platform", integration: "CLI command & subcommand introspection" },
  commands: { category: "execution", integration: "Slash-command & Mod command.run interception" },
  config: { category: "platform", integration: "Settings, env opt-outs & budget cap inspection" },
  constants: { category: "platform", integration: "Canonical role, stage & limit constants" },
  features: { category: "execution", integration: "Feature flag & mode toggle matrix" },
  installer: { category: "platform", integration: "Local marketplace & Claude Code GUI plugin install health" },
  lib: { category: "platform", integration: "Atomic-write & file-lock safety verification" },
  platform: { category: "platform", integration: "Windows/POSIX path & process safety diagnostics" },
  shared: { category: "platform", integration: "Artifact descriptors & handoff envelopes" },
  tools: { category: "execution", integration: "Tool-call interception, pause/mutate/deny breakpoints" },
  types: { category: "platform", integration: "Wire-contract & schema compatibility" },
  utils: { category: "platform", integration: "Utility & formatting helpers" },
  "alias-retirement": { category: "platform", integration: "Deprecated role alias detection & migration audit" },
};

export const OMC_WORKFLOW_PRESETS: OmcWorkflowPreset[] = [
  {
    id: "moore-machine-b",
    name: "Moore Machine B (1956 Classic)",
    omcSubsystem: "classic-automaton",
    description: "Edward F. Moore's classic 4-state sequential machine (q1..q4) with transition & output tables.",
    naturalLanguage: [
      "Start at Q4.",
      "Output of Q1 is 0.",
      "Output of Q2 is 1.",
      "Output of Q3 is 0.",
      "Output of Q4 is 0.",
      "Q4 -> Q2 on 0.",
      "Q4 -> Q2 on 1.",
      "Q1 -> Q2 on 0.",
      "Q1 -> Q3 on 1.",
      "Q2 -> Q1 on 0.",
      "Q2 -> Q3 on 1.",
      "Q3 -> Q1 on 0.",
      "Q3 -> Q2 on 1.",
      "Accept at Q2.",
    ].join("\n"),
  },
  {
    id: "omc-ralph-classic",
    name: "OMC Ralph Verified Loop",
    omcSubsystem: "ralphthon + hooks",
    description: "Classic Ralph-gated build/verify automaton with Bash & Edit pause breakpoints.",
    naturalLanguage: [
      "Start at IDEATE.",
      "IDEATE -> SPEC_LOCK on charter_ready.",
      "SPEC_LOCK -> IMPLEMENT on wip1_claimed.",
      "When entering IMPLEMENT, pause Bash and Edit.",
      "IMPLEMENT -> VERIFY on slice_done.",
      "If VERIFY fails, loop back to IMPLEMENT.",
      "VERIFY -> RALPH_GATE on tests_green.",
      "If RALPH_GATE fails, loop back to IMPLEMENT.",
      "RALPH_GATE -> DELIVER on stop_gate_cleared.",
      "Accept at DELIVER.",
    ].join("\n"),
  },
  {
    id: "omc-team-pipeline",
    name: "OMC Team Staged Pipeline",
    omcSubsystem: "team/runtime-v2 + interop",
    description: "Canonical OMC 5-stage team pipeline (plan -> prd -> exec -> verify -> fix).",
    naturalLanguage: [
      "Start at TEAM_PLAN.",
      "TEAM_PLAN -> TEAM_PRD on plan_frozen.",
      "TEAM_PRD -> TEAM_EXEC on tasks_assigned.",
      "When entering TEAM_EXEC, pause Bash.",
      "TEAM_EXEC -> TEAM_VERIFY on workers_done.",
      "If TEAM_VERIFY fails, loop back to TEAM_FIX.",
      "TEAM_FIX -> TEAM_VERIFY on patch_applied.",
      "TEAM_VERIFY -> TEAM_COMPLETE on qa_passed.",
      "Accept at TEAM_COMPLETE.",
    ].join("\n"),
  },
  {
    id: "omc-factory-frontier",
    name: "OMC Factory Map-Frontier",
    omcSubsystem: "factory + watchdog",
    description: "Map-frontier ingest, fan-out execution, watchdog sweep, and archive.",
    naturalLanguage: [
      "Start at MAP_INGEST.",
      "MAP_INGEST -> FRONTIER_QUEUE on items_indexed.",
      "FRONTIER_QUEUE -> MAP_RUN on worker_dispatched.",
      "When entering MAP_RUN, pause mcp__omc.",
      "MAP_RUN -> WATCHDOG_CHECK on batch_finished.",
      "If WATCHDOG_CHECK fails, loop back to FRONTIER_QUEUE.",
      "WATCHDOG_CHECK -> SYNTHESIZE on zero_leaks.",
      "Accept at SYNTHESIZE.",
    ].join("\n"),
  },
  {
    id: "omc-autopilot",
    name: "OMC Autopilot Autonomous Build",
    omcSubsystem: "workflow + planning + agents",
    description: "Idea-to-PR autonomous cycle with architect sign-off gate.",
    naturalLanguage: [
      "Start at DISCOVER.",
      "DISCOVER -> ARCHITECT on requirements_clear.",
      "ARCHITECT -> CODE on adr_approved.",
      "When entering CODE, pause Edit.",
      "CODE -> TEST_SUITE on build_ok.",
      "If TEST_SUITE fails, loop back to CODE.",
      "TEST_SUITE -> PR_MERGE on suite_green.",
      "Accept at PR_MERGE.",
    ].join("\n"),
  },
  {
    id: "omc-ultraqa",
    name: "OMC UltraQA Hardening Cycle",
    omcSubsystem: "ultragoal + hooks + hud",
    description: "Relentless test -> diagnose -> fix -> CDP X-Ray convergence machine.",
    naturalLanguage: [
      "Start at RUN_CHECKS.",
      "RUN_CHECKS -> CDP_XRAY on unit_pass.",
      "When entering CDP_XRAY, pause cdp_xray_url.",
      "If CDP_XRAY fails, loop back to DIAGNOSE.",
      "DIAGNOSE -> PATCH on root_cause_found.",
      "PATCH -> RUN_CHECKS on fix_written.",
      "CDP_XRAY -> CERTIFIED on zero_defects.",
      "Accept at CERTIFIED.",
    ].join("\n"),
  },
  {
    id: "claude-stream-stepper",
    name: "Claude Code Stream-JSON Stepper",
    omcSubsystem: "tools + hooks + mcp",
    description: "Low-level Claude Code stream-json control_request(can_use_tool) state machine.",
    naturalLanguage: [
      "Start at SESSION_INIT.",
      "SESSION_INIT -> TURN_STREAM on prompt_sent.",
      "TURN_STREAM -> CONTROL_GATE on can_use_tool.",
      "When entering CONTROL_GATE, pause Bash and Write.",
      "If CONTROL_GATE fails, loop back to TURN_STREAM.",
      "CONTROL_GATE -> TOOL_EXEC on approved.",
      "TOOL_EXEC -> TURN_STREAM on tool_result.",
      "TURN_STREAM -> SESSION_RESULT on stop_allowed.",
      "Accept at SESSION_RESULT.",
    ].join("\n"),
  },
];

function countTsFiles(dir: string): { count: number; samples: string[] } {
  let count = 0;
  const samples: string[] = [];
  if (!fs.existsSync(dir)) return { count, samples };
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "__tests__") continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(ts|js|mjs|md)$/.test(e.name) && !e.name.endsWith(".test.ts")) {
        count++;
        if (samples.length < 5) samples.push(path.relative(dir, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(dir);
  return { count, samples };
}

let cachedCatalog: { key: string; at: number; data: OmcFullCatalog } | null = null;

function resolveOmcRoot(workspaceRoot: string): string {
  const candidates = [
    process.env.OMC_REPO_ROOT || "",
    path.join(workspaceRoot, "oh-my-claudecode"),
    path.resolve(workspaceRoot, "..", "oh-my-claudecode"),
    path.resolve(workspaceRoot, "..", "..", "Workflow", "oh-my-claudecode"),
    path.join(os.homedir(), "Projects", "Workflow", "oh-my-claudecode"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "src"))) return c;
  }
  return path.join(workspaceRoot, "oh-my-claudecode");
}

export function scanOmcFullCatalog(workspaceRoot: string, forceRefresh = false): OmcFullCatalog {
  const omcRoot = resolveOmcRoot(workspaceRoot);
  if (!forceRefresh && cachedCatalog && cachedCatalog.key === omcRoot && Date.now() - cachedCatalog.at < 30_000) {
    return cachedCatalog.data;
  }

  let omcVersion = "unknown";
  const pkgPath = path.join(omcRoot, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      omcVersion = JSON.parse(fs.readFileSync(pkgPath, "utf8")).version || "unknown";
    } catch {}
  }

  const srcDir = path.join(omcRoot, "src");
  const subsystems: OmcSubsystemEntry[] = [];
  let totalSourceFiles = 0;

  if (fs.existsSync(srcDir)) {
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "__tests__") continue;
      const stats = countTsFiles(path.join(srcDir, entry.name));
      totalSourceFiles += stats.count;
      const meta = SUBSYSTEM_META[entry.name] ?? {
        category: "platform" as const,
        integration: "Indexed in Debugger OMC catalog & state inspector",
      };
      subsystems.push({
        name: entry.name,
        fileCount: stats.count,
        sampleFiles: stats.samples,
        category: meta.category,
        debuggerIntegration: meta.integration,
        supported: true,
      });
    }
  }
  subsystems.sort((a, b) => b.fileCount - a.fileCount);

  // Discover real skills & agent definitions inside oh-my-claudecode
  const skillsDir = path.join(omcRoot, "skills");
  const skillsDiscovered = fs.existsSync(skillsDir)
    ? fs
        .readdirSync(skillsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
    : [];

  const agentsSrcDir = path.join(srcDir, "agents");
  const agentModulesDiscovered = fs.existsSync(agentsSrcDir)
    ? fs
        .readdirSync(agentsSrcDir)
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
        .map((f) => f.replace(/\.ts$/, ""))
        .sort()
    : [];

  const hooksSrcDir = path.join(srcDir, "hooks");
  const hookModulesDiscovered = fs.existsSync(hooksSrcDir)
    ? fs
        .readdirSync(hooksSrcDir, { withFileTypes: true })
        .filter((e) => !e.name.startsWith("__") && !e.name.endsWith(".test.ts"))
        .map((e) => e.name.replace(/\.ts$/, ""))
        .sort()
    : [];

  const omcStateDir = path.join(workspaceRoot, ".omc", "state");
  const liveOmcStateFiles = fs.existsSync(omcStateDir)
    ? fs.readdirSync(omcStateDir).sort()
    : [];

  const subsystemsSupported = subsystems.filter((s) => s.supported).length;
  const data: OmcFullCatalog = {
    omcVersion,
    omcRoot: omcRoot.replace(/\\/g, "/"),
    subsystemsTotal: subsystems.length,
    subsystemsSupported,
    coveragePct: subsystems.length > 0 ? Math.round((subsystemsSupported / subsystems.length) * 100) : 0,
    totalSourceFiles,
    skillsDiscovered,
    agentModulesDiscovered,
    hookModulesDiscovered,
    subsystems,
    presets: OMC_WORKFLOW_PRESETS,
    liveOmcStateFiles,
    scannedAt: new Date().toISOString(),
  };

  cachedCatalog = { key: omcRoot, at: Date.now(), data };
  return data;
}
