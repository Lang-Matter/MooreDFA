#!/usr/bin/env bun
/**
 * verification/verify-ui.mjs
 *
 * Deterministic, host-free UI verification harness for the Antigravity
 * Orchestrator & Backlog plugin (dist/app.html).
 *
 * What it does:
 *   - Serves dist/app.html under the strict Antigravity default CSP
 *     (default-src 'none'; inline script/style; data:/blob: img/font/media).
 *   - Emulates the Antigravity SEP-1865 MCP App host over postMessage:
 *     ui/initialize -> ui/notifications/initialized -> tool-input + tool-result,
 *     tools/call for every app_* tool, ui/message, ui/update-model-context,
 *     ui/notifications/host-context-changed (dark/light + host CSS variables),
 *     plus global vs aux_pane host capabilities.
 *   - Captures screenshots at 380x820 (side pane), 1280x800 (global) and 320x820
 *     (compact overflow check), in dark and light themes, for the views:
 *     agents, proof drawer, backlog, review-policy (Policy tab), stalls (Stalls tab),
 *     composer and overflow menu (when reachable).
 *   - Collects metrics: console errors, page errors, CSP violations
 *     (securitypolicyviolation), external requests, storage/OPFS probe counts,
 *     opaque-sandbox rendering, document scrollWidth vs clientWidth, element-level
 *     viewport overflow, custom font / external URL counts.
 *   - Runs a computed-style "native look" audit against the two Google Antigravity
 *     reference screenshots and emits verification/report.json + report.md.
 *
 * Usage:
 *   bun verification/verify-ui.mjs             # verify current dist/app.html
 *   bun verification/verify-ui.mjs --baseline  # snapshot baseline (does not touch current shots)
 *
 * Writes ONLY under verification/ (plus Playwright temp under the OS temp dir).
 */

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const APP_HTML_PATH = path.join(ROOT, "dist", "app.html");
const SERVER_MJS_PATH = path.join(ROOT, "dist", "server.mjs");
const SHOTS_ROOT = path.join(HERE, "screenshots");
const FLAGS = new Set(process.argv.slice(2));
const BASELINE_MODE = FLAGS.has("--baseline");
const SHOTS_DIR = BASELINE_MODE ? path.join(SHOTS_ROOT, "baseline") : SHOTS_ROOT;
const REPORT_JSON_PATH = BASELINE_MODE ? path.join(HERE, "report-baseline.json") : path.join(HERE, "report.json");
const REPORT_MD_PATH = BASELINE_MODE ? path.join(HERE, "report-baseline.md") : path.join(HERE, "report.md");
// Debug-only filter (does not write reports): VERIFY_UI_ONLY="agents/380x820/dark,proof" bun verification/verify-ui.mjs
const ONLY_FILTERS = (process.env.VERIFY_UI_ONLY || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Reference assets live outside the repo; missing files are tolerated (notes only).
const REF_IMAGES = [
  {
    id: "ref-sidebar-list",
    path: process.env.VERIFY_UI_REF_SIDEBAR || path.join(os.homedir(), ".gemini", "antigravity", "brain", "3d2227c2-2545-45e6-8469-c79a3824351a", ".user_uploaded", "media_1797686225963_422d9d82.png"),
    cues: [
      "Near-black flat surface (#0f0f10..#17181a) with zero card outlines or boxed containers; hierarchy comes from spacing and muted section labels.",
      "Muted uppercase-free section labels with inline counts ('Pull Requests 2', 'Subagents 6', 'Background Tasks 3', 'Goals 2'); rows are single-line ~13-14px labels with a small leading 16px icon.",
      "Secondary 'See all' links in muted gray; no pill badges, no saturated fills, no outlined buttons.",
      "Monochrome palette apart from a tiny teal/green icon accent; comfortable vertical rhythm (~40px rows) and ~20px horizontal padding.",
    ],
  },
  {
    id: "ref-overflow-menu",
    path: process.env.VERIFY_UI_REF_OVERFLOW || path.join(os.homedir(), ".gemini", "antigravity", "brain", "3d2227c2-2545-45e6-8469-c79a3824351a", ".user_uploaded", "media_1797686911212_ddaef6eb.png"),
    cues: [
      "Compact dark popover sheet (~#1d1e20, ~14px radius, soft shadow, hairline border) anchored under a circular kebab trigger.",
      "Rows: 16px leading icon + 14px regular/medium label, ~36px height, no per-row borders; full-width hover/active fill.",
      "Thin separator lines between action groups; submenu rows end with a subtle chevron; destructive action ('Delete') is the same neutral treatment as the rest.",
      "No colored primary buttons, no badges, no pill chips inside the menu.",
    ],
  },
];

const STRICT_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:;";

// ---------------------------------------------------------------------------
// Host theme variables (standard SEP-1865 hostContext.styles.variables)
// ---------------------------------------------------------------------------

const THEMES = {
  dark: {
    "--color-background-primary": "#131314",
    "--color-background-secondary": "#1e1f20",
    "--color-background-tertiary": "#282a2c",
    "--color-background-inverse": "#e3e3e3",
    "--color-background-disabled": "#303134",
    "--color-background-info": "#0842a0",
    "--color-background-success": "#0f5223",
    "--color-background-warning": "#5d3b00",
    "--color-background-danger": "#601410",
    "--color-text-primary": "#e3e3e3",
    "--color-text-secondary": "#c4c7c5",
    "--color-text-tertiary": "#9aa0a6",
    "--color-text-inverse": "#1f1f1f",
    "--color-text-disabled": "#747775",
    "--color-text-info": "#a8c7fa",
    "--color-text-success": "#81c995",
    "--color-text-warning": "#fdd663",
    "--color-text-danger": "#f2b8b5",
    "--color-border-primary": "#444746",
    "--color-border-secondary": "#2d2f31",
    "--color-border-info": "#669df6",
    "--color-border-success": "#5bb974",
    "--color-border-warning": "#fbbc04",
    "--color-border-danger": "#ee675c",
    "--color-ring-primary": "#a8c7fa",
    "--font-sans": '"Google Sans", "Segoe UI", system-ui, -apple-system, sans-serif',
    "--font-mono": 'ui-monospace, "Cascadia Code", "SFMono-Regular", Consolas, monospace',
  },
  light: {
    "--color-background-primary": "#ffffff",
    "--color-background-secondary": "#f8f9fa",
    "--color-background-tertiary": "#f1f3f4",
    "--color-background-inverse": "#202124",
    "--color-background-disabled": "#e8eaed",
    "--color-background-info": "#e8f0fe",
    "--color-background-success": "#e6f4ea",
    "--color-background-warning": "#fef7e0",
    "--color-background-danger": "#fce8e6",
    "--color-text-primary": "#1f1f1f",
    "--color-text-secondary": "#444746",
    "--color-text-tertiary": "#5f6368",
    "--color-text-inverse": "#ffffff",
    "--color-text-disabled": "#80868b",
    "--color-text-info": "#0b57d0",
    "--color-text-success": "#137333",
    "--color-text-warning": "#8f4f00",
    "--color-text-danger": "#b3261e",
    "--color-border-primary": "#c4c7c5",
    "--color-border-secondary": "#e0e2e0",
    "--color-border-info": "#7cacf8",
    "--color-border-success": "#81c995",
    "--color-border-warning": "#fdd663",
    "--color-border-danger": "#f28b82",
    "--color-ring-primary": "#0b57d0",
    "--font-sans": '"Google Sans", "Segoe UI", system-ui, -apple-system, sans-serif',
    "--font-mono": 'ui-monospace, "Cascadia Code", "SFMono-Regular", Consolas, monospace',
  },
};

const HOST_CAPS = {
  aux_pane: { serverTools: {}, message: { text: {} }, updateModelContext: { text: {} }, openLinks: {} },
  global: { serverTools: {}, openLinks: {} },
};

// ---------------------------------------------------------------------------
// Deterministic synthetic dataset
// ---------------------------------------------------------------------------

const IDS = {
  ROOT: "11111111-1111-4111-8111-111111111111",
  QA: "22222222-2222-4222-8222-222222222222",
  STALLED: "33333333-3333-4333-8333-333333333333",
  GATE: "44444444-4444-4444-8444-444444444444",
  OK: "55555555-5555-4555-8555-555555555555",
  DEAD: "66666666-6666-4666-8666-666666666666",
  NEW_CONV: "77777777-7777-4777-8777-777777777777",
};
const NOW = "2026-12-19T12:48:00.000Z";
const CREATED = "2026-12-19T12:10:00.000Z";
const HASH_A = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const HASH_B = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const SYNTHETIC_BRAIN_WIN = "C:\\Users\\synthetic\\.gemini\\antigravity\\brain";

const clone = (v) => JSON.parse(JSON.stringify(v));

function transcriptPath(id) {
  return `${SYNTHETIC_BRAIN_WIN}\\${id}\\transcript.jsonl`;
}
function transcriptUri(id) {
  return `file:///C:/Users/synthetic/.gemini/antigravity/brain/${id}/transcript.jsonl`;
}

const TAXONOMY_12 = [
  { code: "NO_HEARTBEAT_ACTIVE", label: "No Heartbeat (Active)", category: "liveness", severity: "high", autoRecoverable: true, detectionSignature: "Silent past threshold with zero healthy running children.", falsePositiveGuard: "Excludes waiting_on_children parents.", resolutionPlaybook: "Inspect tail, nudge via send_message, or respawn." },
  { code: "HUNG_TOOL_OR_COMMAND", label: "Hung Tool / Command", category: "tooling", severity: "critical", autoRecoverable: true, detectionSignature: "Pending tool_calls with no result >= hungToolMs.", falsePositiveGuard: "Ignored while child is running.", resolutionPlaybook: "Kill hung process, add non-interactive timeout guard, resume." },
  { code: "ORPHANED_SUBAGENT_WAIT", label: "Orphaned Subagent Wait", category: "hierarchy", severity: "critical", autoRecoverable: true, detectionSignature: "Parent awaiting children that are all killed/missing/stalled.", falsePositiveGuard: "Requires active wait signal.", resolutionPlaybook: "Deliver failure summary or respawn replacement worker." },
  { code: "UNCORRELATED_SPAWN_ZOMBIE", label: "Uncorrelated Spawn / Zombie", category: "hierarchy", severity: "high", autoRecoverable: true, detectionSignature: "Child created >= zombieSpawnMs ago with <= 1 transcript line.", falsePositiveGuard: "Respects startup grace period.", resolutionPlaybook: "Kill zombie slot and re-invoke with valid OMA agent type." },
  { code: "REPEATED_TOOL_ERROR_LOOP", label: "Repeated Tool Error Loop", category: "tooling", severity: "high", autoRecoverable: true, detectionSignature: ">= 3 consecutive tool errors or >= 4 in last 8.", falsePositiveGuard: "Ignores single transient retry.", resolutionPlaybook: "Root-cause via debug-investigator and patch once." },
  { code: "REVIEW_OR_RALPH_LOOP_STAGNATION", label: "Review / Ralph Loop Stagnation", category: "loop", severity: "medium", autoRecoverable: true, detectionSignature: ">= 3 consecutive FSM FAILs or >= 85% maxIterations.", falsePositiveGuard: "Terminal FSM states excluded.", resolutionPlaybook: "Summarize blocking criteria and break deadlock." },
  { code: "INTER_PR_OR_QUEUE_IDLE_GAP", label: "Inter-PR / Queue Idle Gap", category: "queue", severity: "medium", autoRecoverable: true, detectionSignature: "Idle >= queueIdleMs while backlog/FSM/queue has ready work.", falsePositiveGuard: "Never fires while a child is running.", resolutionPlaybook: "Pop and dispatch next ready queued item." },
  { code: "DEAD_RELAY_PATH", label: "Dead Relay Path", category: "hierarchy", severity: "critical", autoRecoverable: true, detectionSignature: "Live nested subagent under a killed ancestor.", falsePositiveGuard: "Killed leaf nodes excluded.", resolutionPlaybook: "Capture unintegrated work and re-attach to live parent." },
  { code: "HUMAN_GATE_OR_EXTERNAL_BLOCK", label: "Human Gate / External Block", category: "external", severity: "human_gate", autoRecoverable: false, detectionSignature: "MFA/OAuth/401/402/CAPTCHA/web_handoff pause.", falsePositiveGuard: "Ignores source-code tool args.", resolutionPlaybook: "DO NOT auto-bypass. Surface exact manual action to user." },
  { code: "CONTEXT_COMPACTION_OR_BUDGET_THRASH", label: "Context Compaction / Budget Thrash", category: "context", severity: "high", autoRecoverable: true, detectionSignature: "Unrecovered CANCELED turn or high cache tokens + repeated reads.", falsePositiveGuard: "Recovered turns ignored.", resolutionPlaybook: "Compact handoff and respawn context-clean worker." },
  { code: "TRANSCRIPT_GROWTH_OR_OVERSIZED_TRUNCATION", label: "Oversized Transcript / Truncation", category: "context", severity: "medium", autoRecoverable: true, detectionSignature: "FILE_TOO_LARGE (>16 MiB) or >= 3 truncated tool results.", falsePositiveGuard: "Single truncated output ignored.", resolutionPlaybook: "Bound future reads; rotate into compact handoff session." },
  { code: "MUTUAL_WAIT_OR_CYCLIC_DEPENDENCY", label: "Mutual Wait / Cyclic Dependency", category: "hierarchy", severity: "critical", autoRecoverable: true, detectionSignature: "CYCLE_DETECTED or two live agents mutually awaiting each other.", falsePositiveGuard: "Unidirectional dispatch excluded.", resolutionPlaybook: "Pick single authoritative owner and send tie-break directive." },
];

const ROOT_LINEAGE = [
  { conversationId: IDS.ROOT, kind: "orchestrator", typeName: "oma-orchestrator", role: "Release Coordinator" },
];
const QA_LINEAGE = [
  ...ROOT_LINEAGE,
  { conversationId: IDS.QA, kind: "sub-orchestrator", typeName: "sub-oma-qa-orchestrator", role: "Frontier QA Orchestrator" },
];
const STALLED_LINEAGE = [
  ...QA_LINEAGE,
  { conversationId: IDS.STALLED, kind: "subagent", typeName: "qa-reviewer", role: "Test Suite Worker" },
];
const GATE_LINEAGE = [
  ...QA_LINEAGE,
  { conversationId: IDS.GATE, kind: "subagent", typeName: "design-reviewer", role: "VM Login Gate Watcher" },
];
const OK_LINEAGE = [
  ...QA_LINEAGE,
  { conversationId: IDS.OK, kind: "subagent", typeName: "docs-curator", role: "Chronicle Writer" },
];
const DEAD_LINEAGE = [
  ...QA_LINEAGE,
  { conversationId: IDS.DEAD, kind: "subagent", typeName: "legacy-worker", role: "Legacy Cleanup Worker" },
];

function mkNode(n) {
  const oma = {
    typeName: n.typeName,
    status: n.omaProof?.status ?? "oma-registered",
    ...(n.omaProof ?? {}),
  };
  if (oma.status === "unregistered") {
    delete oma.definitionHash;
    delete oma.definitionUri;
    delete oma.definedAtLine;
  }
  return {
    conversationId: n.conversationId,
    ...(n.parentConversationId ? { parentConversationId: n.parentConversationId } : {}),
    parentLineage: n.parentLineage,
    kind: n.kind,
    status: n.status ?? "active",
    liveStatus: n.liveStatus ?? "running",
    statusSource: n.statusSource ?? "transcript-mtime",
    typeName: n.typeName,
    role: n.role,
    requestedModel: n.requestedModel ?? "Gemini Neon (High)",
    resolvedModel: n.resolvedModel ?? n.requestedModel ?? "Gemini Neon (High)",
    createdAt: n.createdAt ?? CREATED,
    lastSeenAt: n.lastSeenAt ?? NOW,
    transcriptUri: transcriptUri(n.conversationId),
    lineCount: n.lineCount ?? 140,
    omaProof: oma,
    hasKillProof: n.hasKillProof ?? false,
    hasInvocationProof: n.kind !== "orchestrator",
    warningCount: n.warningCount ?? 0,
    warningCodes: n.warningCodes ?? [],
    excerptPreview: n.excerptPreview ?? `[${n.liveStatus ?? "running"}] ${n.role} · ${n.typeName}`,
    children: n.children ?? [],
  };
}

const N_STALLED = mkNode({
  conversationId: IDS.STALLED,
  parentConversationId: IDS.QA,
  parentLineage: STALLED_LINEAGE,
  kind: "subagent",
  liveStatus: "running",
  typeName: "qa-reviewer",
  role: "Test Suite Worker",
  lineCount: 118,
  omaProof: { status: "oma-registered", definitionHash: HASH_A, definedAtLine: 120 },
});
const N_GATE = mkNode({
  conversationId: IDS.GATE,
  parentConversationId: IDS.QA,
  parentLineage: GATE_LINEAGE,
  kind: "subagent",
  liveStatus: "idle",
  typeName: "design-reviewer",
  role: "VM Login Gate Watcher",
  requestedModel: "Gemini Flash (Medium)",
  resolvedModel: "Gemini Flash (Medium)",
  lineCount: 58,
  omaProof: { status: "workspace-registered", definitionHash: HASH_A, definedAtLine: 64 },
});
const N_OK = mkNode({
  conversationId: IDS.OK,
  parentConversationId: IDS.QA,
  parentLineage: OK_LINEAGE,
  kind: "subagent",
  liveStatus: "running",
  typeName: "docs-curator",
  role: "Chronicle Writer",
  requestedModel: "Gemini Flash (Low)",
  resolvedModel: "Gemini Flash (Low)",
  lineCount: 204,
  omaProof: { status: "oma-registered", definitionHash: HASH_A, definedAtLine: 88 },
});
const N_DEAD = mkNode({
  conversationId: IDS.DEAD,
  parentConversationId: IDS.QA,
  parentLineage: DEAD_LINEAGE,
  kind: "subagent",
  status: "killed",
  liveStatus: "killed",
  statusSource: "kill-proof",
  typeName: "legacy-worker",
  role: "Legacy Cleanup Worker",
  requestedModel: "Gemini Flash (Low)",
  resolvedModel: "Gemini Flash (Low)",
  lineCount: 37,
  hasKillProof: true,
  hasInvocationProof: true,
  warningCount: 1,
  warningCodes: ["UNREGISTERED_AGENT"],
  omaProof: { status: "unregistered" },
  excerptPreview: "[killed] Legacy Cleanup Worker · legacy-worker · killed by superseded directive",
});
const N_QA = mkNode({
  conversationId: IDS.QA,
  parentConversationId: IDS.ROOT,
  parentLineage: QA_LINEAGE,
  kind: "sub-orchestrator",
  liveStatus: "idle",
  typeName: "sub-oma-qa-orchestrator",
  role: "Frontier QA Orchestrator",
  lineCount: 312,
  omaProof: { status: "plugin-registered", definitionHash: HASH_A, definedAtLine: 42 },
  children: [N_STALLED, N_GATE, N_OK, N_DEAD],
});
const N_ROOT = mkNode({
  conversationId: IDS.ROOT,
  parentLineage: ROOT_LINEAGE,
  kind: "orchestrator",
  liveStatus: "running",
  typeName: "oma-orchestrator",
  role: "Release Coordinator",
  lineCount: 486,
  omaProof: { status: "oma-registered", definitionHash: HASH_A, definedAtLine: 18 },
  children: [N_QA],
});

const SESSIONS = [
  {
    sessionId: IDS.ROOT,
    transcriptUri: transcriptUri(IDS.ROOT),
    sizeBytes: 184320,
    modifiedAt: NOW,
    hasChildren: true,
    childCount: 5,
    isLikelySubagent: false,
    liveStatus: "running",
  },
];

const TREE = {
  sessionId: IDS.ROOT,
  root: N_ROOT,
  stats: {
    nodeCount: 6,
    orchestratorCount: 1,
    subOrchestratorCount: 1,
    subagentCount: 4,
    runningCount: 3,
    idleCount: 2,
    killedCount: 1,
    maxDepthReached: 2,
    truncatedByLimits: false,
  },
  compliance: { compliant: false, unregisteredCount: 1, ownedAgentCount: 6 },
  warningCount: 1,
  loadedAt: NOW,
};

const NODE_DEPTH = {
  [IDS.ROOT]: 0,
  [IDS.QA]: 1,
  [IDS.STALLED]: 2,
  [IDS.GATE]: 2,
  [IDS.OK]: 2,
  [IDS.DEAD]: 2,
};
const NODE_BY_ID = {};
(function indexNodes(node) {
  NODE_BY_ID[node.conversationId] = node;
  for (const c of node.children) indexNodes(c);
})(N_ROOT);

const STALL_SUMMARY = {
  stalledCount: 2,
  autoRecoverableCount: 1,
  humanGateCount: 1,
  waitingOnChildrenCount: 1,
  stalledByNodeId: {
    [IDS.STALLED]: {
      severity: "critical",
      autoRecoverable: true,
      codes: ["HUNG_TOOL_OR_COMMAND"],
      headline: "Pending run_command exceeded 180s without result.",
    },
    [IDS.GATE]: {
      severity: "human_gate",
      autoRecoverable: false,
      codes: ["HUMAN_GATE_OR_EXTERNAL_BLOCK"],
      headline: "Paused at AGY Test-VM sign-in prompt (manual action required).",
    },
  },
};

const STALL_FINDINGS = [
  {
    code: "HUNG_TOOL_OR_COMMAND",
    label: "Hung Tool / Command",
    severity: "critical",
    category: "tooling",
    autoRecoverable: true,
    conversationId: IDS.STALLED,
    shortId: IDS.STALLED.slice(0, 8),
    role: "Test Suite Worker",
    typeName: "qa-reviewer",
    kind: "subagent",
    parentLineage: STALLED_LINEAGE,
    transcriptPath: transcriptPath(IDS.STALLED),
    lineNumber: 94,
    evidenceSummary: "run_command issued 245s ago with no tool result (hung git/test prompt).",
    falsePositiveGuard: "No running child descendants.",
    resolutionPlaybook: "Cancel hung command, add GIT_TERMINAL_PROMPT=0 timeout guard, and resume.",
    detectedAt: NOW,
  },
  {
    code: "HUMAN_GATE_OR_EXTERNAL_BLOCK",
    label: "Human Gate / External Block",
    severity: "human_gate",
    category: "external",
    autoRecoverable: false,
    conversationId: IDS.GATE,
    shortId: IDS.GATE.slice(0, 8),
    role: "VM Login Gate Watcher",
    typeName: "design-reviewer",
    kind: "subagent",
    parentLineage: GATE_LINEAGE,
    transcriptPath: transcriptPath(IDS.GATE),
    lineNumber: 58,
    evidenceSummary: "web_handoff paused at sign-in / MFA screen inside isolated AGY Test VM.",
    falsePositiveGuard: "Excluded write_file/edit_file args.",
    resolutionPlaybook: "DO NOT auto-bypass. Surface [From: Stall Recovery Orchestrator] manual sign-in request.",
    detectedAt: NOW,
  },
];

const STALL_THRESHOLDS = {
  hungToolMs: 180000,
  silentSubagentMs: 300000,
  silentOrchestratorMs: 900000,
  zombieSpawnMs: 120000,
  errorLoopThreshold: 3,
  humanGateQuestionMs: 300000,
  mutualWaitMs: 180000,
  queueIdleMs: 300000,
  highCacheReadTokens: 480000,
};

const STALL_REPORT_BASE = {
  sessionId: IDS.ROOT,
  auditedAt: NOW,
  totalNodes: 6,
  healthyCount: 2,
  waitingOnChildrenCount: 1,
  killedCount: 1,
  stalledNodeCount: 2,
  autoRecoverableCount: 1,
  humanGateCount: 1,
  thresholds: STALL_THRESHOLDS,
  findings: STALL_FINDINGS,
  humanEscalations: [STALL_FINDINGS[1]],
  waitingOnChildrenIds: [IDS.QA],
  summary: STALL_SUMMARY,
  recoveryPlan: null,
};

const RECOVERY_DIRECTIVE =
  "/oma-orchestration [spawn-new: Stall Recovery Orchestrator] Diagnose Test Suite Worker (33333333) HUNG_TOOL_OR_COMMAND using debug-investigator; escalate VM Login Gate Watcher (44444444) to user without bypassing.";

const STALL_PLAN_TARGETS = [
  {
    conversationId: IDS.STALLED,
    shortId: IDS.STALLED.slice(0, 8),
    role: "Test Suite Worker",
    typeName: "qa-reviewer",
    kind: "subagent",
    parentLineage: STALLED_LINEAGE,
    stallCodes: ["HUNG_TOOL_OR_COMMAND"],
    severity: "critical",
    evidenceSummary: STALL_FINDINGS[0].evidenceSummary,
    transcriptRef: `${transcriptPath(IDS.STALLED)}:L94`,
    resolutionPlaybook: STALL_FINDINGS[0].resolutionPlaybook,
  },
];

const BACKLOG_ITEMS = [
  {
    id: "bl-1",
    kind: "prompt",
    title: "Harden stall detector tail reader",
    body: "Add bounded tail inspection for hung run_command detection and cover it with a false-positive regression test.",
    status: "draft",
    tags: ["stall-recovery", "p0"],
    order: 0,
    dispatchMode: "existing",
    recipient: { mode: "general" },
    createdAt: "2026-12-19T10:05:00.000Z",
    updatedAt: "2026-12-19T10:05:00.000Z",
  },
  {
    id: "bl-2",
    kind: "note",
    title: "VM sign-in gate follow-up",
    body: "Complete AGY Test-VM sign-in manually once the VM boots, then resume the VM Login Gate Watcher.\nDo not bypass MFA.",
    status: "held",
    tags: ["vm-gate", "manual"],
    order: 1,
    dispatchMode: "existing",
    recipient: {
      mode: "target",
      conversationId: IDS.QA,
      role: "Frontier QA Orchestrator",
      typeName: "sub-oma-qa-orchestrator",
      syntaxToken: "[Frontier QA Orchestrator]",
    },
    createdAt: "2026-12-19T10:20:00.000Z",
    updatedAt: "2026-12-19T10:35:00.000Z",
  },
  {
    id: "bl-3",
    kind: "prompt",
    title: "Spawn reviewer for pass 9",
    body: "/oma-orchestration [spawn-new: QA Sub-Orchestrator] Run pass 9 review over the Antigravity UI redesign and verify strict CSP + 380px side pane.",
    status: "sent",
    tags: ["qa", "spawn"],
    order: 2,
    dispatchMode: "spawn-new-orchestrator",
    newOrchestratorRole: "QA Sub-Orchestrator",
    spawnScope: "nested-sub-orchestrator",
    recipient: { mode: "general" },
    createdAt: "2026-12-19T10:40:00.000Z",
    updatedAt: NOW,
    sentAt: NOW,
  },
  {
    id: "bl-4",
    kind: "prompt",
    title: "[P0] Investigate hung run_command in Test Suite Worker and verify timeout guard",
    body:
      "Inspect transcript tail L94, kill the hung git/test prompt, add GIT_TERMINAL_PROMPT=0 and a 120s non-interactive timeout, then resume.\nUnbroken-token check: " +
      "gobp-overflow-probe-".repeat(6) +
      "end",
    status: "held",
    tags: ["debug", "hung-tool", "priority-high"],
    order: 3,
    dispatchMode: "existing",
    recipient: {
      mode: "target",
      conversationId: IDS.STALLED,
      role: "Test Suite Worker",
      typeName: "qa-reviewer",
      syntaxToken: "[Test Suite Worker]",
    },
    createdAt: "2026-12-19T11:00:00.000Z",
    updatedAt: "2026-12-19T11:10:00.000Z",
  },
  {
    id: "bl-5",
    kind: "note",
    title: "Weekly release checklist notes",
    body: "- Verify strict CSP default-src 'none'\n- Verify 380px side pane and 1280px global layouts\n- Confirm OMA compliance\n- Archive chronicle screenshots",
    status: "draft",
    tags: ["release"],
    order: 4,
    dispatchMode: "existing",
    recipient: { mode: "general" },
    createdAt: "2026-12-19T11:20:00.000Z",
    updatedAt: "2026-12-19T11:20:00.000Z",
  },
];

function collectAllTags(items) {
  const set = new Set();
  for (const item of items) for (const t of item.tags) set.add(t);
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

// Proof packets per node -----------------------------------------------------

function buildProof(nodeId) {
  const node = NODE_BY_ID[nodeId];
  const parent = node.parentConversationId ? NODE_BY_ID[node.parentConversationId] : null;
  const tpath = transcriptPath(node.conversationId);
  const turi = transcriptUri(node.conversationId);
  const oma = node.omaProof;
  const proof = {
    conversationId: node.conversationId,
    ...(node.parentConversationId ? { parentConversationId: node.parentConversationId } : {}),
    parentLineage: node.parentLineage,
    kind: node.kind,
    status: node.status,
    liveStatus: node.liveStatus,
    statusSource: node.statusSource,
    typeName: node.typeName,
    role: node.role,
    requestedModel: node.requestedModel,
    resolvedModel: node.resolvedModel,
    parentModel: parent?.resolvedModel ?? node.resolvedModel,
    createdAt: node.createdAt,
    lastSeenAt: node.lastSeenAt,
    transcriptMtime: node.lastSeenAt,
    transcriptPath: tpath,
    transcriptUri: turi,
    lineCount: node.lineCount,
    depth: NODE_DEPTH[nodeId] ?? 0,
    omaProof: {
      typeName: node.typeName,
      status: oma.status,
      description: `${node.typeName} agent definition`,
      ...(oma.definitionHash ? { definitionHash: oma.definitionHash } : {}),
      ...(oma.definitionUri ? { definitionUri: oma.definitionUri } : {}),
      ...(oma.definedAtLine !== undefined ? { definedAtLine: oma.definedAtLine } : {}),
      ...(oma.status !== "unregistered"
        ? {
            definitionPath: `C:\\Users\\synthetic\\.oma\\.agents\\agents\\${node.typeName}.md`,
            definedInTranscriptPath: tpath,
            definedInTranscriptUri: turi,
          }
        : {}),
    },
    invocationProof: {
      transcriptPath: tpath,
      transcriptUri: turi,
      lineNumber: 12,
      byteOffset: 2048,
      byteLength: 512,
      sha256ExcerptHash: HASH_B,
      rawExcerptRedacted: `{"tool":"invoke_subagent","agent":"${node.typeName}","role":"${node.role}"}`,
      toolName: "invoke_subagent",
    },
    ...(node.liveStatus === "killed"
      ? {
          killProof: {
            transcriptPath: tpath,
            transcriptUri: turi,
            lineNumber: 37,
            byteOffset: 18432,
            byteLength: 240,
            sha256ExcerptHash: HASH_A,
            rawExcerptRedacted: '{"tool":"kill_subagent","reason":"superseded"}',
            toolName: "kill_subagent",
          },
        }
      : {}),
    warnings:
      node.warningCount > 0
        ? [
            {
              code: "UNREGISTERED_AGENT",
              message: "Agent type 'legacy-worker' is not registered in OMA, workspace, or plugin registries.",
              lineNumber: 5,
            },
          ]
        : [],
  };
  return proof;
}

const PROOFS = {};
for (const id of Object.keys(NODE_BY_ID)) PROOFS[id] = buildProof(id);

// Review policy objects ------------------------------------------------------

const REVIEW_POLICY_PRESETS = {
  "fast-3-pass": {
    enabled: true,
    ralphLoop: { enabled: true, minRounds: 3, currentRound: 0, maxIterations: 25, requireUnanimousPass: true },
    qaPipeline: {
      preset: "fast-3-pass",
      reviewers: ["qa-reviewer", "design-reviewer", "frontend-engineer"],
      allowedModels: "gemini-only",
      requireInlinePrReviews: false,
      requireVisualGate: false,
      requireTestsGreen: true,
      requireDesignerOnDevTeam: true,
      requireFrontendOnDevTeam: true,
    },
    gates: { failClosed: true, closeReopenLastCatch: false, minPassingScore: 8.5, goldenUiFreeze: true, autoSpawnStallDebugger: false },
    spawnPolicy: {
      allowSpawnSubagents: true,
      allowSpawnSubOrchestrators: true,
      maxChildSubagents: 6,
      maxNestingDepth: 3,
      allowedAgentTypes: [],
      handoffRule: "auto",
      requirePolicyInheritance: true,
    },
    customProperties: {},
    notes: "",
  },
  "trinity-8-12": {
    enabled: true,
    ralphLoop: { enabled: true, minRounds: 8, currentRound: 0, maxIterations: 100, requireUnanimousPass: true },
    qaPipeline: {
      preset: "trinity-8-12",
      reviewers: ["qa-reviewer#1", "qa-reviewer#2", "qa-reviewer#3A", "qa-reviewer#3B-xhigh"],
      allowedModels: "gemini-only",
      requireInlinePrReviews: true,
      requireVisualGate: true,
      requireTestsGreen: true,
      requireDesignerOnDevTeam: true,
      requireFrontendOnDevTeam: true,
    },
    gates: { failClosed: true, closeReopenLastCatch: true, minPassingScore: 9.0, goldenUiFreeze: true, autoSpawnStallDebugger: true },
    spawnPolicy: {
      allowSpawnSubagents: true,
      allowSpawnSubOrchestrators: true,
      maxChildSubagents: 10,
      maxNestingDepth: 4,
      allowedAgentTypes: [],
      handoffRule: "auto",
      requirePolicyInheritance: true,
    },
    customProperties: {},
    notes: "",
  },
  "frontier-11-15": {
    enabled: true,
    ralphLoop: { enabled: true, minRounds: 11, currentRound: 0, maxIterations: 100, requireUnanimousPass: true },
    qaPipeline: {
      preset: "frontier-11-15",
      reviewers: ["qa-reviewer#1", "qa-reviewer#2", "qa-reviewer#3A", "qa-reviewer#3B-xhigh"],
      allowedModels: "gemini-only",
      requireInlinePrReviews: true,
      requireVisualGate: true,
      requireTestsGreen: true,
      requireDesignerOnDevTeam: true,
      requireFrontendOnDevTeam: true,
    },
    gates: { failClosed: true, closeReopenLastCatch: true, minPassingScore: 9.5, goldenUiFreeze: true, autoSpawnStallDebugger: true },
    spawnPolicy: {
      allowSpawnSubagents: true,
      allowSpawnSubOrchestrators: true,
      maxChildSubagents: 12,
      maxNestingDepth: 5,
      allowedAgentTypes: [],
      handoffRule: "auto",
      requirePolicyInheritance: true,
    },
    customProperties: {},
    notes: "",
  },
};
const REVIEW_DEFAULTS = {
  enabled: true,
  ralphLoop: { enabled: false, minRounds: 0, currentRound: 0, maxIterations: 1, requireUnanimousPass: false },
  qaPipeline: {
    preset: "custom",
    reviewers: [],
    allowedModels: "inherit-session",
    requireInlinePrReviews: false,
    requireVisualGate: false,
    requireTestsGreen: false,
    requireDesignerOnDevTeam: false,
    requireFrontendOnDevTeam: false,
  },
  gates: {
    failClosed: false,
    closeReopenLastCatch: false,
    minPassingScore: 0,
    goldenUiFreeze: false,
    autoSpawnStallDebugger: false,
  },
  spawnPolicy: {
    allowSpawnSubagents: true,
    allowSpawnSubOrchestrators: true,
    maxChildSubagents: 50,
    maxNestingDepth: 6,
    allowedAgentTypes: [],
    handoffRule: "auto",
    requirePolicyInheritance: true,
  },
  customProperties: {},
  notes: "",
};

const QA_OVERRIDES = {
  gates: { minPassingScore: 9.5, autoSpawnStallDebugger: true },
  notes: "Frontier QA sub-orchestrator: enforce visual gate, golden UI freeze, and green tests before handoff.",
};
const QA_EFFECTIVE = clone(REVIEW_POLICY_PRESETS["frontier-11-15"]);
QA_EFFECTIVE.gates.minPassingScore = 9.5;
QA_EFFECTIVE.gates.autoSpawnStallDebugger = true;
QA_EFFECTIVE.notes = QA_OVERRIDES.notes;

const STALLED_OVERRIDES = {
  qaPipeline: { requireVisualGate: false },
  notes: "Test Suite Worker uses the fast review loop for the hotfix branch.",
};
const STALLED_EFFECTIVE = clone(REVIEW_POLICY_PRESETS["fast-3-pass"]);
STALLED_EFFECTIVE.qaPipeline.requireVisualGate = false;
STALLED_EFFECTIVE.notes = STALLED_OVERRIDES.notes;

const REVIEW_SCOPES = {
  [`orchestrator:${IDS.QA}`]: {
    scopeType: "orchestrator",
    scopeId: IDS.QA,
    presetApplied: "frontier-11-15",
    overrides: QA_OVERRIDES,
    updatedAt: "2026-12-19T11:30:00.000Z",
  },
  [`subagent:${IDS.STALLED}`]: {
    scopeType: "subagent",
    scopeId: IDS.STALLED,
    presetApplied: "fast-3-pass",
    overrides: STALLED_OVERRIDES,
    updatedAt: "2026-12-19T11:45:00.000Z",
  },
};

const REVIEW_SOURCE_KEYS = ["enabled", "ralphLoop", "qaPipeline", "gates", "spawnPolicy", "customProperties", "notes"];

function makeResolved(scopeType, scopeId, effective, opts = {}) {
  const hasOwn = Boolean(opts.hasOwnOverride);
  const inheritedFrom = opts.inheritedFrom ?? "default";
  const ownOverrides = opts.ownOverrides ?? {};
  const sources = {};
  for (const key of REVIEW_SOURCE_KEYS) {
    if (key === "customProperties") {
      sources[key] = hasOwn && ownOverrides.customProperties ? scopeType : inheritedFrom === "default" ? "default" : inheritedFrom;
    } else if (hasOwn && (key === "notes" ? ownOverrides.notes !== undefined : true)) {
      sources[key] = scopeType;
    } else {
      sources[key] = inheritedFrom;
    }
  }
  return {
    scopeType,
    scopeId,
    hasOwnOverride: hasOwn,
    ownOverrides: hasOwn ? clone(ownOverrides) : {},
    effective: clone(effective),
    sources,
    ...(opts.updatedAt ? { updatedAt: opts.updatedAt } : {}),
  };
}

const REVIEW_EFFECTIVE = {
  [IDS.ROOT]: makeResolved("orchestrator", IDS.ROOT, REVIEW_DEFAULTS, { hasOwnOverride: false, inheritedFrom: "default" }),
  [IDS.QA]: makeResolved("orchestrator", IDS.QA, QA_EFFECTIVE, {
    hasOwnOverride: true,
    ownOverrides: QA_OVERRIDES,
    updatedAt: REVIEW_SCOPES[`orchestrator:${IDS.QA}`].updatedAt,
  }),
  [IDS.STALLED]: makeResolved("subagent", IDS.STALLED, STALLED_EFFECTIVE, {
    hasOwnOverride: true,
    ownOverrides: STALLED_OVERRIDES,
    updatedAt: REVIEW_SCOPES[`subagent:${IDS.STALLED}`].updatedAt,
  }),
  [IDS.GATE]: makeResolved("subagent", IDS.GATE, QA_EFFECTIVE, { hasOwnOverride: false, inheritedFrom: "orchestrator" }),
  [IDS.OK]: makeResolved("subagent", IDS.OK, QA_EFFECTIVE, { hasOwnOverride: false, inheritedFrom: "orchestrator" }),
  [IDS.DEAD]: makeResolved("subagent", IDS.DEAD, QA_EFFECTIVE, { hasOwnOverride: false, inheritedFrom: "orchestrator" }),
};

function summarizePolicy(resolved) {
  return {
    scopeType: resolved.scopeType,
    preset: resolved.effective.qaPipeline.preset,
    hasOwnOverride: resolved.hasOwnOverride,
    enabled: resolved.effective.enabled,
    minRounds: resolved.effective.ralphLoop.minRounds,
    currentRound: resolved.effective.ralphLoop.currentRound,
    maxIterations: resolved.effective.ralphLoop.maxIterations,
    allowSpawnSubagents: resolved.effective.spawnPolicy.allowSpawnSubagents,
    maxChildSubagents: resolved.effective.spawnPolicy.maxChildSubagents,
    handoffRule: resolved.effective.spawnPolicy.handoffRule,
  };
}

const REVIEW_SUMMARY_BY_SCOPE = {};
for (const [id, resolved] of Object.entries(REVIEW_EFFECTIVE)) REVIEW_SUMMARY_BY_SCOPE[id] = summarizePolicy(resolved);

function formatSpawnCharter(resolved) {
  const p = resolved.effective;
  const lines = [
    "--- Spawn Policy Charter ---",
    `scope: ${resolved.scopeType}:${resolved.scopeId} (preset=${p.qaPipeline.preset}, ownOverride=${resolved.hasOwnOverride})`,
    `enabled: ${p.enabled}`,
    `ralphLoop: enabled=${p.ralphLoop.enabled}, minRounds=${p.ralphLoop.minRounds}, currentRound=${p.ralphLoop.currentRound}, maxIterations=${p.ralphLoop.maxIterations}, requireUnanimousPass=${p.ralphLoop.requireUnanimousPass}`,
    `qaPipeline: preset=${p.qaPipeline.preset}, reviewers=[${p.qaPipeline.reviewers.join(", ")}], allowedModels=${p.qaPipeline.allowedModels}, inlinePr=${p.qaPipeline.requireInlinePrReviews}, visualGate=${p.qaPipeline.requireVisualGate}, testsGreen=${p.qaPipeline.requireTestsGreen}`,
    `gates: failClosed=${p.gates.failClosed}, closeReopenLastCatch=${p.gates.closeReopenLastCatch}, minPassingScore=${p.gates.minPassingScore}, goldenUiFreeze=${p.gates.goldenUiFreeze}, autoSpawnStallDebugger=${p.gates.autoSpawnStallDebugger}`,
    `spawnPolicy: allowSubagents=${p.spawnPolicy.allowSpawnSubagents}, allowSubOrchestrators=${p.spawnPolicy.allowSpawnSubOrchestrators}, maxChildSubagents=${p.spawnPolicy.maxChildSubagents}, maxNestingDepth=${p.spawnPolicy.maxNestingDepth}, allowedAgentTypes=[${p.spawnPolicy.allowedAgentTypes.join(", ")}], handoffRule=${p.spawnPolicy.handoffRule}, requirePolicyInheritance=${p.spawnPolicy.requirePolicyInheritance}`,
  ];
  if (p.notes.trim()) lines.push(`notes: ${p.notes}`);
  lines.push("--- End Policy Charter ---");
  return lines.join("\n");
}

const CHARTER_BY_SCOPE = {};
for (const [id, resolved] of Object.entries(REVIEW_EFFECTIVE)) CHARTER_BY_SCOPE[id] = formatSpawnCharter(resolved);

// Scene payload builders ------------------------------------------------------

function buildScene(view, opts = {}) {
  const defaultTab = opts.defaultTab ?? (view === "backlog" ? "backlog" : "orchestrators");
  const routing = {
    ...(view ? { view } : {}),
    defaultTab,
    ...(opts.focusScopeId ? { focusScopeId: opts.focusScopeId } : {}),
  };
  const payload = {
    ...routing,
    sessions: SESSIONS,
    activeSessionId: IDS.ROOT,
    tree: TREE,
    stallSummary: STALL_SUMMARY,
    reviewSummaryByScopeId: REVIEW_SUMMARY_BY_SCOPE,
    backlogCount: BACKLOG_ITEMS.length,
    backlogItems: BACKLOG_ITEMS,
  };
  return {
    toolInput: clone(routing),
    toolResult: {
      content: [
        {
          type: "text",
          text: `Opened panel (view=${view ?? "legacy"}, defaultTab=${defaultTab}${opts.focusScopeId ? `, focus ${opts.focusScopeId.slice(0, 8)}` : ""}).`,
        },
      ],
      structuredContent: clone(payload),
    },
  };
}

const SCENES = {
  agents: buildScene("agents", { defaultTab: "agents" }),
  backlog: buildScene("backlog", { defaultTab: "backlog" }),
  policy: buildScene("review-policy", { defaultTab: "orchestrators", focusScopeId: IDS.QA }),
  stalls: buildScene("stalled", { defaultTab: "orchestrators" }),
  legacy_orchestrators: buildScene(null, { defaultTab: "orchestrators" }),
  legacy_backlog: buildScene(null, { defaultTab: "backlog" }),
};

// ---------------------------------------------------------------------------
// Strict-CSP mock Antigravity host page
// ---------------------------------------------------------------------------

function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function buildHostHtml({ mode, theme, scene, sandbox }) {
  const config = {
    sandbox: sandbox || "same-origin",
    scenes: SCENES,
    themes: THEMES,
    hostCaps: HOST_CAPS,
    ids: IDS,
    now: NOW,
    sessions: SESSIONS,
    tree: TREE,
    stallSummary: STALL_SUMMARY,
    reviewSummaryByScopeId: REVIEW_SUMMARY_BY_SCOPE,
    backlogItems: BACKLOG_ITEMS,
    allTags: collectAllTags(BACKLOG_ITEMS),
    proofs: PROOFS,
    stallReportBase: STALL_REPORT_BASE,
    taxonomy: TAXONOMY_12,
    recoveryDirective: RECOVERY_DIRECTIVE,
    recoveryTargets: STALL_PLAN_TARGETS,
    stallFindings: STALL_FINDINGS,
    reviewPresets: REVIEW_POLICY_PRESETS,
    reviewDefaults: REVIEW_DEFAULTS,
    reviewScopes: REVIEW_SCOPES,
    reviewEffective: REVIEW_EFFECTIVE,
    charterByScope: CHARTER_BY_SCOPE,
  };
  const bg = THEMES[theme]["--color-background-primary"];

  return `<!doctype html>
<html lang="en" data-theme="${theme}"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Mock Antigravity SEP-1865 Host</title>
<link rel="icon" href="data:," />
<style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:${bg}}
#frame-slot,#app-frame{width:100%;height:100vh;border:0;display:block}
</style></head>
<body>
<div id="frame-slot"></div>
<script>
window.__HOST_CONFIG__ = ${safeJsonForScript(config)};
(function () {
  var CFG = window.__HOST_CONFIG__;
  var params = new URLSearchParams(location.search);
  var mode = params.get("mode") === "global" ? "global" : "aux_pane";
  var theme = params.get("theme") === "light" ? "light" : "dark";
  var sceneName = params.get("scene") || "agents";
  var sandboxMode = params.get("sandbox") === "opaque" || CFG.sandbox === "opaque" ? "opaque" : "same-origin";
  var scene = CFG.scenes[sceneName] || CFG.scenes.agents;
  var THEMES = CFG.themes;
  var clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  var state = {
    initialized: false, initCount: 0, initializedCount: 0, toolInputSent: false, toolResultSent: false,
    themeChanges: 0, scene: sceneName, mode: mode, theme: theme, sandbox: sandboxMode, unknownTools: []
  };
  var log = [];
  var backlog = clone(CFG.backlogItems);
  var reviewScopes = clone(CFG.reviewScopes);
  var reviewEffective = clone(CFG.reviewEffective);
  var pushLog = function (entry) { entry.seq = log.length + 1; log.push(entry); if (log.length > 300) log.shift(); };

  var hostCaps = mode === "global" ? CFG.hostCaps.global : CFG.hostCaps.aux_pane;
  function hostContext() {
    return {
      theme: theme,
      styles: { variables: THEMES[theme] },
      platform: "web",
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      locale: "en-US",
      timeZone: "UTC"
    };
  }
  var iframe = null;
  function post(msg) { if (iframe && iframe.contentWindow) iframe.contentWindow.postMessage(msg, "*"); }
  function reply(id, result) { post({ jsonrpc: "2.0", id: id, result: result }); }
  function ok(text, structuredContent) { return { content: [{ type: "text", text: text }], structuredContent: structuredContent }; }
  function fail(text) { return { content: [{ type: "text", text: "Error: " + text }], isError: true }; }
  function mergeDeep(base, patch) {
    var out = clone(base);
    if (!patch || typeof patch !== "object") return out;
    Object.keys(patch).forEach(function (k) {
      var v = patch[k];
      if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) out[k] = mergeDeep(out[k], v);
      else out[k] = clone(v);
    });
    return out;
  }
  function charterFor(resolved) {
    var p = resolved.effective;
    var lines = [
      "--- Spawn Policy Charter ---",
      "scope: " + resolved.scopeType + ":" + resolved.scopeId + " (preset=" + p.qaPipeline.preset + ", ownOverride=" + resolved.hasOwnOverride + ")",
      "enabled: " + p.enabled,
      "ralphLoop: enabled=" + p.ralphLoop.enabled + ", minRounds=" + p.ralphLoop.minRounds + ", currentRound=" + p.ralphLoop.currentRound + ", maxIterations=" + p.ralphLoop.maxIterations + ", requireUnanimousPass=" + p.ralphLoop.requireUnanimousPass,
      "qaPipeline: preset=" + p.qaPipeline.preset + ", reviewers=[" + p.qaPipeline.reviewers.join(", ") + "], allowedModels=" + p.qaPipeline.allowedModels + ", inlinePr=" + p.qaPipeline.requireInlinePrReviews + ", visualGate=" + p.qaPipeline.requireVisualGate + ", testsGreen=" + p.qaPipeline.requireTestsGreen,
      "gates: failClosed=" + p.gates.failClosed + ", closeReopenLastCatch=" + p.gates.closeReopenLastCatch + ", minPassingScore=" + p.gates.minPassingScore + ", goldenUiFreeze=" + p.gates.goldenUiFreeze + ", autoSpawnStallDebugger=" + p.gates.autoSpawnStallDebugger,
      "spawnPolicy: allowSubagents=" + p.spawnPolicy.allowSpawnSubagents + ", allowSubOrchestrators=" + p.spawnPolicy.allowSpawnSubOrchestrators + ", maxChildSubagents=" + p.spawnPolicy.maxChildSubagents + ", maxNestingDepth=" + p.spawnPolicy.maxNestingDepth + ", allowedAgentTypes=[" + p.spawnPolicy.allowedAgentTypes.join(", ") + "], handoffRule=" + p.spawnPolicy.handoffRule + ", requirePolicyInheritance=" + p.spawnPolicy.requirePolicyInheritance
    ];
    if (p.notes && String(p.notes).trim()) lines.push("notes: " + p.notes);
    lines.push("--- End Policy Charter ---");
    return lines.join("\\n");
  }

  function handleTool(name, args) {
    args = args || {};
    if (name === "app_list_sessions") {
      return ok("Found " + CFG.sessions.length + " sessions.", { sessions: CFG.sessions, total: CFG.sessions.length });
    }
    if (name === "app_get_session_tree") {
      return ok("Loaded session tree.", {
        activeSessionId: CFG.ids.ROOT,
        tree: CFG.tree,
        stallSummary: CFG.stallSummary,
        reviewSummaryByScopeId: CFG.reviewSummaryByScopeId
      });
    }
    if (name === "app_get_agent_proof") {
      var proof = CFG.proofs[args.conversationId];
      return proof ? ok("Loaded proof packet for " + args.conversationId + ".", { proof: proof }) : fail("Node " + args.conversationId + " not found.");
    }
    if (name === "app_list_backlog") {
      return ok("Loaded " + backlog.length + " backlog items.", { items: backlog, totalCount: backlog.length, allTags: CFG.allTags });
    }
    if (name === "app_upsert_backlog_item") {
      var existingIdx = -1;
      for (var i = 0; i < backlog.length; i++) if (backlog[i].id === args.id) existingIdx = i;
      var item;
      if (existingIdx >= 0) {
        item = Object.assign({}, backlog[existingIdx], args, { updatedAt: CFG.now });
        backlog[existingIdx] = item;
      } else {
        item = Object.assign({
          id: "bl-" + (backlog.length + 1), kind: "prompt", title: args.title || "Untitled", body: args.body || "",
          status: "draft", tags: [], order: backlog.length, dispatchMode: "existing", recipient: { mode: "general" },
          createdAt: CFG.now, updatedAt: CFG.now
        }, args);
        backlog.push(item);
      }
      return ok("Saved backlog item '" + item.title + "' (" + item.id + ").", { item: item, totalCount: backlog.length });
    }
    if (name === "app_delete_backlog_item") {
      var before = backlog.length;
      backlog = backlog.filter(function (it) { return it.id !== args.id; });
      return ok(before !== backlog.length ? "Deleted backlog item " + args.id + "." : "Backlog item " + args.id + " not found.", { deleted: before !== backlog.length, id: args.id, totalCount: backlog.length });
    }
    if (name === "app_reorder_backlog") {
      var order = Array.isArray(args.orderedIds) ? args.orderedIds : [];
      backlog.sort(function (a, b) { var ia = order.indexOf(a.id), ib = order.indexOf(b.id); if (ia < 0) ia = 9999; if (ib < 0) ib = 9999; return ia - ib; });
      backlog.forEach(function (it, idx) { it.order = idx; });
      return ok("Reordered " + backlog.length + " backlog items.", { items: backlog });
    }
    if (name === "app_export_backlog") {
      return ok("Exported " + backlog.length + " backlog item(s).", { schemaVersion: 1, exportedAt: CFG.now, itemCount: backlog.length, items: backlog });
    }
    if (name === "app_import_backlog") {
      return ok("Preview: 0 new, 0 duplicate(s), 0 skipped.", { ok: true, newIds: [], duplicateIds: [], skippedCount: 0, errors: [], items: [] });
    }
    if (name === "app_resolve_recipient") {
      var input = String(args.input || "");
      var m = /^\\s*\\/(?:oma-orchestration|reply-agent)\\s+([\\[{])([^\\]}]+)[\\]}]/.exec(input);
      var token = m ? m[0].trim().split(/\\s+/).slice(0, 2).join(" ") : "";
      return ok("Resolved '" + token + "' -> Test Suite Worker (33333333, running, delivery=send_message).", {
        sessionId: CFG.ids.ROOT, status: "resolved", token: token, deliveryMode: "send_message",
        match: { conversationId: CFG.ids.STALLED, shortId: "33333333", role: "Test Suite Worker", typeName: "qa-reviewer", kind: "subagent", liveStatus: "running" },
        candidates: []
      });
    }
    if (name === "app_detect_stalls") {
      var rep = clone(CFG.stallReportBase);
      if (args.includeTaxonomy) rep.taxonomy = CFG.taxonomy;
      return ok("Detected 2 stalled node(s) in " + CFG.ids.ROOT + " (1 auto-recoverable, 1 human gate, 1 healthy waiting_on_children) [HUNG_TOOL_OR_COMMAND, HUMAN_GATE_OR_EXTERNAL_BLOCK].", rep);
    }
    if (name === "app_build_stall_recovery_plan") {
      var gateOnly = args.targetConversationId === CFG.ids.GATE;
      var targets = gateOnly ? [] : clone(CFG.recoveryTargets);
      var directive = targets.length ? CFG.recoveryDirective : "";
      return ok(targets.length ? "Built stall recovery plan." : "No auto-recoverable stalls matched (1 human gate escalation(s)).", {
        generatedAt: CFG.now, sessionId: CFG.ids.ROOT, spawnScope: args.spawnScope || "nested-sub-orchestrator",
        sendMeta: args.spawnScope === "new-session" ? { "com.google.antigravity/message": { target: "new" } } : undefined,
        targetNodes: targets, humanEscalations: [CFG.stallFindings[1]], directive: directive, directiveBytes: directive.length, truncated: false
      });
    }
    if (name === "app_get_review_settings") {
      var out = {
        sessionId: CFG.ids.ROOT, presets: CFG.reviewPresets, defaults: CFG.reviewDefaults,
        scopes: reviewScopes, effectiveByScopeId: reviewEffective, totalScopes: Object.keys(reviewScopes).length
      };
      if (args.includeCharterForScopeId) {
        var target = reviewEffective[args.includeCharterForScopeId];
        if (target) out.spawnCharter = CFG.charterByScope[args.includeCharterForScopeId] || charterFor(target);
      }
      return ok("Loaded review settings (" + Object.keys(reviewScopes).length + " stored override(s), " + Object.keys(reviewEffective).length + " resolved node(s)).", out);
    }
    if (name === "app_upsert_review_settings") {
      var st = args.scopeType, sid = args.scopeId;
      var key = st + ":" + sid;
      var prevResolved = reviewEffective[sid];
      var basePolicy = args.preset && CFG.reviewPresets[args.preset] ? CFG.reviewPresets[args.preset] : (prevResolved ? prevResolved.effective : CFG.reviewDefaults);
      var record = {
        scopeType: st, scopeId: sid, presetApplied: args.preset || (prevResolved && prevResolved.effective.qaPipeline.preset) || "custom",
        overrides: clone(args.patch || {}), updatedAt: CFG.now
      };
      reviewScopes[key] = record;
      var effective = mergeDeep(basePolicy, args.patch || {});
      var sources = {};
      ["enabled", "ralphLoop", "qaPipeline", "gates", "spawnPolicy", "customProperties", "notes"].forEach(function (k) { sources[k] = st; });
      var resolved = { scopeType: st, scopeId: sid, hasOwnOverride: true, ownOverrides: clone(args.patch || {}), effective: effective, sources: sources, updatedAt: CFG.now };
      reviewEffective[sid] = resolved;
      return ok("Saved " + st + " review policy for " + sid.slice(0, 8) + " (preset=" + effective.qaPipeline.preset + ").", {
        record: record, resolved: resolved, spawnCharter: charterFor(resolved)
      });
    }
    if (name === "app_delete_review_settings") {
      var dkey = args.scopeType + ":" + args.scopeId;
      var existed = Object.prototype.hasOwnProperty.call(reviewScopes, dkey);
      if (existed) delete reviewScopes[dkey];
      return ok(existed ? "Reset " + args.scopeType + " policy for " + String(args.scopeId).slice(0, 8) + " to inherited." : "No override existed.", {
        deleted: existed, scopeType: args.scopeType, scopeId: args.scopeId
      });
    }
    state.unknownTools.push(name);
    pushLog({ dir: "app->host", kind: "unknown-tool", name: name, args: args });
    return ok("ok (mock generic)", {});
  }

  window.addEventListener("message", function (ev) {
    if (!iframe || ev.source !== iframe.contentWindow) return;
    var msg = ev.data;
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return;
    var method = msg.method;
    if (method === "ui/initialize") {
      state.initCount++;
      pushLog({ dir: "app->host", kind: "request", method: method });
      return reply(msg.id, {
        protocolVersion: (msg.params && msg.params.protocolVersion) || "2026-01-26",
        hostInfo: { name: "MockAntigravityHost", version: "1.0.0" },
        hostCapabilities: hostCaps,
        hostContext: hostContext()
      });
    }
    if (method === "ui/notifications/initialized") {
      state.initialized = true;
      state.initializedCount++;
      pushLog({ dir: "app->host", kind: "initialized" });
      if (msg.id !== undefined) reply(msg.id, {});
      setTimeout(function () {
        if (state.toolInputSent) return;
        state.toolInputSent = true;
        pushLog({ dir: "host->app", kind: "tool-input", scene: sceneName });
        post({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: scene.toolInput } });
        setTimeout(function () {
          if (state.toolResultSent) return;
          state.toolResultSent = true;
          pushLog({ dir: "host->app", kind: "tool-result", scene: sceneName });
          post({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: scene.toolResult });
        }, 25);
      }, 25);
      return;
    }
    if (method === "tools/call") {
      var name = msg.params && msg.params.name;
      var targs = (msg.params && msg.params.arguments) || {};
      pushLog({ dir: "app->host", kind: "tool-call", name: name, args: targs });
      var result = handleTool(name, targs);
      return reply(msg.id, result);
    }
    if (method === "ui/message") {
      pushLog({ dir: "app->host", kind: "message", params: msg.params || {} });
      var p = msg.params || {};
      var target = p._meta && p._meta["com.google.antigravity/message"] && p._meta["com.google.antigravity/message"].target;
      return reply(msg.id, target === "new" ? { _meta: { "com.google.antigravity/message": { conversationId: CFG.ids.NEW_CONV || "77777777-7777-4777-8777-777777777777" } } } : {});
    }
    if (method === "ui/update-model-context") {
      pushLog({ dir: "app->host", kind: "update-model-context", params: msg.params || {} });
      return reply(msg.id, {});
    }
    if (method === "ui/open-link") {
      pushLog({ dir: "app->host", kind: "open-link", url: msg.params && msg.params.url });
      return reply(msg.id, {});
    }
    if (method === "com.google.antigravity/toggle-aux-pane") {
      var r = mode === "global" ? { isError: true } : {};
      pushLog({ dir: "app->host", kind: "toggle-aux-pane", params: msg.params || {}, result: r });
      return reply(msg.id, r);
    }
    if (method === "ui/request-display-mode") return reply(msg.id, { mode: "inline" });
    if (method === "ping") return reply(msg.id, {});
    if (method === "tools/list") return reply(msg.id, { tools: [] });
    if (method.indexOf("notifications/") === 0) return;
    pushLog({ dir: "app->host", kind: "other-request", method: method });
    if (msg.id !== undefined) reply(msg.id, {});
  });

  window.__host = {
    state: state,
    log: log,
    setTheme: function (nextTheme) {
      if (!THEMES[nextTheme]) return false;
      theme = nextTheme;
      state.theme = nextTheme;
      document.documentElement.setAttribute("data-theme", nextTheme);
      document.body.style.background = THEMES[nextTheme]["--color-background-primary"];
      state.themeChanges++;
      pushLog({ dir: "host->app", kind: "host-context-changed", theme: nextTheme });
      post({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: nextTheme, styles: { variables: THEMES[nextTheme] } } });
      return true;
    },
    getSummary: function () {
      return {
        state: clone(state),
        toolCalls: log.filter(function (e) { return e.kind === "tool-call"; }).map(function (e) { return { name: e.name, args: e.args }; }),
        unknownTools: state.unknownTools.slice(),
        messages: log.filter(function (e) { return e.kind === "message"; }).map(function (e) { return e.params; }),
        contextUpdates: log.filter(function (e) { return e.kind === "update-model-context"; }).length,
        openLinks: log.filter(function (e) { return e.kind === "open-link"; }).length,
        toggleAuxPane: log.filter(function (e) { return e.kind === "toggle-aux-pane"; }).map(function (e) { return e.result; }),
        requests: log.filter(function (e) { return e.kind === "request" || e.kind === "other-request"; }).map(function (e) { return e.method; })
      };
    }
  };

  iframe = document.createElement("iframe");
  iframe.id = "app-frame";
  iframe.title = "Orchestrators and Backlog";
  iframe.setAttribute("sandbox", sandboxMode === "opaque" ? "allow-scripts" : "allow-scripts allow-same-origin");
  iframe.setAttribute("src", "/app.html?scene=" + encodeURIComponent(sceneName) + "&theme=" + encodeURIComponent(theme) + "&mode=" + encodeURIComponent(mode));
  document.getElementById("frame-slot").appendChild(iframe);
})();
</script>
</body></html>`;
}

// ---------------------------------------------------------------------------
// Init scripts (CSP listener + API/storage/network probes)
// ---------------------------------------------------------------------------

const CSP_INIT = `(() => {
  try {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__cspViolations.push({
        effectiveDirective: e.effectiveDirective || "",
        violatedDirective: e.violatedDirective || "",
        blockedURI: e.blockedURI || "",
        sourceFile: (e.sourceFile || "").slice(0, 140),
        lineNumber: e.lineNumber || 0,
        columnNumber: e.columnNumber || 0,
        disposition: e.disposition || ""
      });
    });
  } catch (e) {}
})();`;

const PROBE_INIT = `(() => {
  const probe = { fetch: 0, xhrOpen: 0, xhrSend: 0, webSocket: 0, sendBeacon: 0, localStorage: 0, sessionStorage: 0, indexedDB: 0, opfs: 0, caches: 0, clipboardWrite: 0, clipboardRead: 0, errors: [] };
  try { window.__probe = probe; } catch (e) { return; }
  const note = (k) => { try { probe[k]++; } catch (e) {} };
  try {
    const _fetch = window.fetch;
    if (typeof _fetch === "function") { window.fetch = function (...a) { note("fetch"); return _fetch.apply(this, a); }; }
  } catch (e) { probe.errors.push("fetch wrap: " + e.message); }
  try {
    const XP = XMLHttpRequest.prototype; const _open = XP.open, _send = XP.send;
    XP.open = function (...a) { note("xhrOpen"); return _open.apply(this, a); };
    XP.send = function (...a) { note("xhrSend"); return _send.apply(this, a); };
  } catch (e) { probe.errors.push("xhr wrap: " + e.message); }
  try {
    const WS = window.WebSocket;
    if (typeof WS === "function") { const W = function (...a) { note("webSocket"); return new WS(...a); }; W.prototype = WS.prototype; Object.assign(W, WS); window.WebSocket = W; }
  } catch (e) { probe.errors.push("ws wrap: " + e.message); }
  try { if (navigator.sendBeacon) { const _sb = navigator.sendBeacon.bind(navigator); navigator.sendBeacon = function (...a) { note("sendBeacon"); return _sb(...a); }; } } catch (e) {}
  for (const storeName of ["localStorage", "sessionStorage"]) {
    try {
      const orig = window[storeName];
      if (!orig) continue;
      const wrap = {
        getItem(k) { note(storeName); return orig.getItem(k); },
        setItem(k, v) { note(storeName); return orig.setItem(k, v); },
        removeItem(k) { note(storeName); return orig.removeItem(k); },
        clear() { note(storeName); return orig.clear(); },
        key(i) { note(storeName); return orig.key(i); },
        get length() { note(storeName); return orig.length; }
      };
      Object.defineProperty(window, storeName, { configurable: true, get() { return wrap; } });
    } catch (e) {}
  }
  try {
    const idb = window.indexedDB;
    if (idb && typeof idb.open === "function") {
      const _open = idb.open.bind(idb);
      try { idb.open = function (...a) { note("indexedDB"); return _open(...a); }; } catch (e) { probe.errors.push("idb wrap: " + e.message); }
    }
  } catch (e) {}
  try {
    if (navigator.storage && typeof navigator.storage.getDirectory === "function") {
      const _gd = navigator.storage.getDirectory.bind(navigator.storage);
      try { navigator.storage.getDirectory = function (...a) { note("opfs"); return _gd(...a); }; } catch (e) { probe.errors.push("opfs wrap: " + e.message); }
    }
  } catch (e) {}
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      const _cw = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = function (...a) { note("clipboardWrite"); return _cw(...a); };
    }
  } catch (e) {}
  try {
    if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
      const _cr = navigator.clipboard.readText.bind(navigator.clipboard);
      navigator.clipboard.readText = function (...a) { note("clipboardRead"); return _cr(...a); };
    }
  } catch (e) {}
  try { if (window.caches) { const _o = caches.open.bind(caches); caches.open = function (...a) { note("caches"); return _o(...a); }; } } catch (e) {}
})();`;

// ---------------------------------------------------------------------------
// Static scan of dist/app.html (external URLs / custom fonts)
// ---------------------------------------------------------------------------

function staticScan(html) {
  const count = (s, re) => (s.match(re) || []).length;
  const styleBlocks = Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
    .map((m) => m[1])
    .join("\n");
  const scriptBlocks = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))
    .map((m) => m[1])
    .join("\n");
  const markup = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "<script></script>")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "<style></style>");
  const urls = new Set();
  const urlRe = /https?:\/\/[A-Za-z0-9._~:\/?#\[\]@!$&'()*+,;=%-]+/g;
  let m;
  while ((m = urlRe.exec(html))) {
    try {
      urls.add(new URL(m[0]).origin);
    } catch {
      urls.add(m[0].slice(0, 48));
    }
  }
  const markupAnyProto = count(markup, /\b(?:src|href)\s*=\s*["']https?:/gi);
  const markupExternalRefs = count(markup, /<(?:script|link|img|iframe|source|video|audio|object|embed)\b[^>]*\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//gi);
  const markupSchemeRelative = count(markup, /\b(?:src|href)\s*=\s*["']\/\//gi);
  const cssExternalUrls = count(styleBlocks, /url\(\s*["']?\s*(?:https?:)?\/\//gi);
  const cssImports = count(styleBlocks, /@import\b/gi);
  const fontFaceRules = count(styleBlocks, /@font-face\b/gi);
  const googleFontsRefs = count(html, /fonts\.(?:googleapis|gstatic)\.com/gi);
  const markupExternalResourceRefs = markupExternalRefs + markupAnyProto + markupSchemeRelative;
  return {
    appHtmlBytes: Buffer.byteLength(html, "utf8"),
    markupBytesStripped: Buffer.byteLength(markup, "utf8"),
    styleBlockBytes: Buffer.byteLength(styleBlocks, "utf8"),
    scriptBlockBytes: Buffer.byteLength(scriptBlocks, "utf8"),
    externalResourceUrlCount: markupExternalResourceRefs + cssExternalUrls + cssImports + googleFontsRefs,
    markupExternalResourceRefs,
    externalCssUrls: cssExternalUrls,
    cssImports,
    fontFaceRules,
    googleFontsRefs,
    customFontSourceCount: fontFaceRules + cssImports + googleFontsRefs,
    externalUrlStringLiterals: count(html, /https?:\/\//g),
    externalUrlOriginsInSource: Array.from(urls).sort(),
    linkTags: count(markup, /<link\b/gi),
    scriptSrcAttrs: count(markup, /<script\b[^>]*\bsrc\s*=/gi),
    inlineScripts: count(markup, /<script\b/gi) - count(markup, /<script\b[^>]*\bsrc\s*=/gi),
    inlineStyles: count(markup, /<style\b/gi),
    imgTags: count(markup, /<img\b/gi),
    imgSrcAttrs: count(markup, /<img\b[^>]*\bsrc\s*=/gi),
    cssUrlFunctions: count(styleBlocks, /url\(/g),
    cssDataUrls: count(styleBlocks, /url\(\s*["']?data:/gi),
    staticFetchCalls: count(scriptBlocks, /\bfetch\s*\(/g),
    staticXhrMentions: count(scriptBlocks, /\bXMLHttpRequest\b/g),
    staticWebSocketMentions: count(scriptBlocks, /\bnew\s+WebSocket\s*\(/g),
    staticSendBeaconMentions: count(scriptBlocks, /navigator\s*\.\s*sendBeacon/g),
    staticEventSourceMentions: count(scriptBlocks, /\bEventSource\b/g),
  };
}

// ---------------------------------------------------------------------------
// Playwright loading + static file scanning helpers
// ---------------------------------------------------------------------------

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE_PATH,
    path.join(os.homedir(), "Projects", "Workflow", "studio", "node_modules", "playwright", "index.mjs"),
    "playwright",
    "playwright-core",
  ].filter(Boolean);
  const errors = [];
  for (const candidate of candidates) {
    try {
      if (candidate.startsWith("playwright")) return await import(candidate);
      if (fs.existsSync(candidate)) return await import(pathToFileURL(candidate).href);
    } catch (error) {
      errors.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error("Unable to load Playwright. Tried:\n" + errors.join("\n"));
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Browser-side audit/probe functions (serialized into the app frame)
// ---------------------------------------------------------------------------

function pageAudit() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const de = document.documentElement;
  const body = document.body;
  if (!body) return { error: "no body" };
  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const clsOf = (el) => {
    const c = typeof el.className === "string" ? el.className : el.getAttribute("class") || "";
    return norm(c).slice(0, 90);
  };
  const descOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? "#" + el.id : "";
    const cls = clsOf(el);
    const c = cls ? "." + cls.split(" ").slice(0, 3).join(".") : "";
    return (tag + id + c).slice(0, 110);
  };
  const skipTags = /^(SCRIPT|STYLE|LINK|META|TITLE|HEAD|NOSCRIPT|TEMPLATE|BR|WBR|OPTION|OPTGROUP)$/;
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
    if (el.closest("[hidden]")) return false;
    if (r.bottom <= -3000 || r.top >= vh + 3000) return false;
    return true;
  };
  const parseColor = (s) => {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/i.exec(String(s || "").trim());
    if (!m) return null;
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  };
  const colorStats = (c) => {
    if (!c) return { chroma: 0, sat: 0, light: 0, alpha: 0 };
    const r = c.r / 255, g = c.g / 255, b = c.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const light = (max + min) / 2;
    const d = max - min;
    let sat = 0;
    if (d > 0.0001) sat = light > 0.5 ? d / (2 - max - min) : d / (max + min);
    return { chroma: d, sat, light, alpha: c.a };
  };
  const hexOf = (c) => {
    if (!c) return "";
    const h = [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
    return "#" + h + (c.a < 0.995 ? "@" + c.a.toFixed(2) : "");
  };
  const bodyCs = getComputedStyle(body);
  const bodyBg = parseColor(bodyCs.backgroundColor);
  const bodyBgHex = hexOf(bodyBg);
  const isChromatic = (st) => st.chroma >= 0.085 || (st.sat >= 0.5 && st.chroma >= 0.04);
  const isOutermostBg = (el, cs, rawBg) => {
    const parent = el.parentElement;
    if (!parent) return true;
    const pcs = getComputedStyle(parent);
    return pcs.backgroundColor !== rawBg;
  };

  const all = Array.from(body.querySelectorAll("*")).filter((el) => !skipTags.test(el.tagName) && isVisible(el));
  const counts = {
    borderedCards: 0,
    borderedSurfaces: 0,
    pills: 0,
    chromaticBg: 0,
    boxShadowElements: 0,
    gradientElements: 0,
    ellipsizedText: 0,
    tinyTextElements: 0,
    outlinedButtons: 0,
    chromaticButtons: 0,
    nativeSelects: 0,
    iconSvgs: 0,
    hiddenElements: body.querySelectorAll("[hidden]").length,
  };
  const fontHist = new Map();
  const radiusHist = new Map();
  const bgArea = new Map();
  const textColorHist = new Map();
  const borderColorHist = new Map();
  const samples = { borderedCards: [], pills: [], chromatic: [], shadows: [], gradients: [], ellipsized: [], chromaticButtons: [] };
  const buttonLabels = [];
  let buttons = 0, links = 0, inputs = 0, selects = 0, textareas = 0, textElements = 0, interactive = 0;
  let chromaticArea = 0;
  const overflowEls = [];
  const clippedEls = [];

  const addSample = (arr, item, max) => { if (arr.length < max) arr.push(item); };
  const textSnippet = (el) => norm(el.innerText || "").slice(0, 42);

  for (const el of all) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const tag = el.tagName;
    const area = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
    const radiusRaw = cs.borderTopLeftRadius || "0";
    const radiusPct = radiusRaw.endsWith("%");
    // Resolve percentage radii to effective pixels (a 6px dot at 50% has a 3px radius, not a 50px pill).
    const radius = radiusPct ? (parseFloat(radiusRaw) / 100) * Math.min(r.width, r.height) : parseFloat(radiusRaw) || 0;
    const hasOwnText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0);
    const isButton = el.matches('button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]');
    const isControl = el.matches('button, input, select, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="textbox"], [role="combobox"]');
    const isSvgIcon = tag === "svg" || (tag === "SVG" && el.querySelector("path,circle,rect,line,polyline"));

    if (tag === "BUTTON" || el.getAttribute("role") === "button") buttons++;
    if (tag === "A") links++;
    if (tag === "INPUT") inputs++;
    if (tag === "SELECT") { selects++; counts.nativeSelects++; }
    if (tag === "TEXTAREA") textareas++;
    if (isButton || tag === "A" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || /^(button|tab|menuitem|option|textbox|combobox|switch|checkbox|radio|treeitem)$/.test(el.getAttribute("role") || "")) interactive++;
    if (isSvgIcon) counts.iconSvgs++;

    // Typography
    if (hasOwnText) {
      textElements++;
      const fs = Math.round((parseFloat(cs.fontSize) || 0) * 2) / 2;
      fontHist.set(fs, (fontHist.get(fs) || 0) + 1);
      if (fs > 0 && fs < 11) counts.tinyTextElements++;
      const tc = hexOf(parseColor(cs.color));
      if (tc) {
        const key = tc;
        const e = textColorHist.get(key) || { color: key, count: 0, area: 0 };
        e.count++;
        e.area += area;
        textColorHist.set(key, e);
      }
      if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) {
        counts.ellipsizedText++;
        addSample(samples.ellipsized, { desc: descOf(el), text: textSnippet(el), clientWidth: el.clientWidth, scrollWidth: el.scrollWidth }, 6);
      }
    }

    // Radius histogram (surfaces / controls only)
    if (radius > 0 && (isControl || parseColor(cs.backgroundColor)?.a > 0.1 || parseFloat(cs.borderTopWidth) > 0)) {
      const key = Math.round(radius) + "px";
      radiusHist.set(key, (radiusHist.get(key) || 0) + 1);
    }

    // Pills — capsule-shaped badges/chips/buttons. Exclude tiny circular status dots
    // (6px indicators are part of the native grammar) and toggle-switch parts.
    const isTinyDot = r.width <= 10 && r.height <= 10 && radiusPct;
    const isSwitchPart = Boolean(el.closest(".gobp-switch")) || el.matches('[role="switch"], .gobp-switch-track');
    const pillLike = !isTinyDot && !isSwitchPart && (radius >= 50 || (r.height <= 34 && radius >= Math.max(9, (r.height - 2) / 2 - 0.6) && r.width > r.height * 1.15));
    if (pillLike && !(tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA")) {
      counts.pills++;
      addSample(samples.pills, { desc: descOf(el), text: textSnippet(el), radius: Math.round(radius), h: Math.round(r.height), w: Math.round(r.width) }, 8);
    }

    // Borders
    const bws = ["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"].map((k) => parseFloat(cs[k]) || 0);
    const bss = ["borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle"].map((k) => cs[k]);
    const bc = parseColor(cs.borderTopColor);
    const hasAnyBorder = bws.some((w, i) => w >= 0.5 && bss[i] !== "none" && (bc ? bc.a > 0.03 : true));
    const allBorder = bws.every((w, i) => w >= 0.5 && bss[i] !== "none") && (bc ? bc.a > 0.03 : false);
    if (hasAnyBorder) {
      const bhex = hexOf(bc);
      if (bhex) {
        const e = borderColorHist.get(bhex) || { color: bhex, count: 0 };
        e.count++;
        borderColorHist.set(bhex, e);
      }
    }
    if (allBorder && area >= 200 && !isControl) counts.borderedSurfaces++;
    const pads = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"].map((k) => parseFloat(cs[k]) || 0);
    // Card/container heuristic: avoid tiny inline badges (span 45x20) — require a real box.
    // Input shells (e.g., the rounded chat composer that wraps a textarea) and transient
    // menus/popovers are controls, not content cards.
    if (
      allBorder &&
      !isControl &&
      !el.closest("button") &&
      !el.matches('[role="menu"], [role="listbox"], .gobp-menu') &&
      !el.querySelector("textarea, input, select") &&
      radius >= 4 &&
      Math.min.apply(null, pads) >= 4 &&
      r.width >= 96 &&
      r.height >= 28 &&
      r.width * r.height >= 2400 &&
      !/^(HR|IMG|SVG|PATH|PRE|CODE)$/.test(tag)
    ) {
      counts.borderedCards++;
      addSample(samples.borderedCards, {
        desc: descOf(el),
        text: textSnippet(el),
        border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${hexOf(bc) || cs.borderTopColor}`,
        radius: Math.round(radius),
        bg: hexOf(parseColor(cs.backgroundColor)),
        size: `${Math.round(r.width)}x${Math.round(r.height)}`,
      }, 8);
    }

    // Backgrounds
    const rawBg = cs.backgroundColor;
    const bg = parseColor(rawBg);
    if (bg && bg.a > 0.02) {
      const st = colorStats(bg);
      if (bg.a > 0.15) {
        const key = hexOf(bg);
        const e = bgArea.get(key) || { color: key, area: 0, count: 0 };
        e.area += area;
        e.count++;
        bgArea.set(key, e);
      }
      const isBody = el === body || el === de;
      if (!isBody && area >= 300 && bg.a > 0.15 && isChromatic(st)) {
        const outer = isOutermostBg(el, cs, rawBg);
        const planar = r.width * r.height >= 600 && r.width < vw * 1.5;
        if (planar && (outer || r.height >= 24)) {
          counts.chromaticBg++;
          if (outer) chromaticArea += area;
          addSample(samples.chromatic, {
            desc: descOf(el),
            bg: hexOf(bg),
            area: Math.round(area),
            chroma: Number(st.chroma.toFixed(3)),
            sat: Number(st.sat.toFixed(2)),
            text: textSnippet(el),
            size: `${Math.round(r.width)}x${Math.round(r.height)}`,
          }, 12);
        }
      }
    }
    if (cs.boxShadow && cs.boxShadow !== "none" && r.width >= 48 && r.height >= 24 && r.width * r.height >= 1600) {
      counts.boxShadowElements++;
      addSample(samples.shadows, { desc: descOf(el), shadow: cs.boxShadow.slice(0, 90), radius: Math.round(radius) }, 5);
    }
    if (cs.backgroundImage && cs.backgroundImage.includes("gradient")) {
      counts.gradientElements++;
      addSample(samples.gradients, { desc: descOf(el), image: cs.backgroundImage.slice(0, 90) }, 4);
    }

    // Buttons
    if (isButton) {
      const label = norm(el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || "").slice(0, 44);
      if (label) addSample(buttonLabels, label, 40);
      const outlined = hasAnyBorder && bws.some((w) => w >= 0.5);
      if (outlined) counts.outlinedButtons++;
      if (bg && bg.a > 0.5 && isChromatic(colorStats(bg))) {
        counts.chromaticButtons++;
        addSample(samples.chromaticButtons, { desc: descOf(el), label, bg: hexOf(bg), color: hexOf(parseColor(cs.color)) }, 8);
      }
    }

    // Horizontal overflow
    if (!isControl || tag === "BUTTON") {
      const minVisibleW = Math.min(r.right, vw) - Math.max(r.left, 0);
      if (r.right > vw + 1 || r.left < -1) {
        const spill = Math.max(r.right - vw, -r.left);
        overflowEls.push({
          desc: descOf(el),
          text: textSnippet(el),
          left: Math.round(r.left),
          right: Math.round(r.right),
          width: Math.round(r.width),
          spillPx: Math.round(spill),
          visiblePart: Math.round(minVisibleW),
        });
      }
      if (
        !isControl &&
        cs.overflowX === "visible" &&
        el.scrollWidth > el.clientWidth + 1 &&
        el.clientWidth > 20 &&
        tag !== "HTML" && tag !== "BODY" &&
        (el.innerText || "").trim().length > 0
      ) {
        clippedEls.push({ desc: descOf(el), text: textSnippet(el), clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, spillPx: el.scrollWidth - el.clientWidth });
      }
    }
  }

  const sortHist = (map, keyName, limit) =>
    Array.from(map.values()).sort((a, b) => b.count - a.count).slice(0, limit);
  const fontHistogram = Array.from(fontHist.entries())
    .map(([size, count]) => ({ size, count }))
    .sort((a, b) => b.count - a.count || a.size - b.size)
    .slice(0, 10);
  const radiusHistogram = Array.from(radiusHist.entries())
    .map(([radius, count]) => ({ radius, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  const bgHistogram = Array.from(bgArea.values())
    .sort((a, b) => b.area - a.area)
    .slice(0, 8)
    .map((e) => ({ color: e.color, area: Math.round(e.area), count: e.count }));
  const textColorHistogram = sortHist(textColorHist, "color", 7).map((e) => ({ color: e.color, count: e.count }));
  const borderColorHistogram = sortHist(borderColorHist, "color", 6);

  overflowEls.sort((a, b) => b.spillPx - a.spillPx);
  clippedEls.sort((a, b) => b.spillPx - a.spillPx);

  // Resources / runtime fonts
  const resources = [];
  try {
    for (const e of performance.getEntriesByType("resource")) {
      let external = false;
      try {
        const u = new URL(e.name, location.href);
        external = !/^(data:|blob:|about:)/.test(e.name) && u.origin !== location.origin;
      } catch (err) {
        external = !/^(data:|blob:|about:)/.test(e.name);
      }
      resources.push({ name: e.name.slice(0, 140), initiatorType: e.initiatorType, external });
    }
  } catch (err) {}
  const externalResources = resources.filter((r) => r.external);
  let runtimeFontFaces = 0;
  let fontFamilies = [];
  try {
    if (document.fonts) {
      runtimeFontFaces = document.fonts.size;
      fontFamilies = Array.from(document.fonts).map((f) => f.family).slice(0, 6);
    }
  } catch (err) {}

  // Header / landmarks
  const headerEl = document.querySelector("header, [role='banner'], .gobp-header");
  const headerVisible = headerEl && isVisible(headerEl);
  const hcs = headerVisible ? getComputedStyle(headerEl) : null;
  const hr = headerVisible ? headerEl.getBoundingClientRect() : null;
  const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,[role="heading"]')).filter(isVisible).map((e) => norm(e.innerText).slice(0, 60)).filter(Boolean).slice(0, 12);
  const activeTabEls = Array.from(document.querySelectorAll('[role="tab"][aria-selected="true"], [aria-current="true"], [aria-current="page"], [aria-pressed="true"]')).filter(isVisible);
  const activeTabs = activeTabEls.map((e) => norm(e.innerText || e.getAttribute("aria-label") || "").slice(0, 50)).filter(Boolean);

  const docOverflowPx = Math.max(0, de.scrollWidth - de.clientWidth, body.scrollWidth - body.clientWidth);
  return {
    viewport: { width: vw, height: vh, dpr: window.devicePixelRatio || 1 },
    theme: {
      attr: de.getAttribute("data-theme") || "",
      colorScheme: getComputedStyle(de).colorScheme || "",
      hostVarBg: getComputedStyle(de).getPropertyValue("--color-background-primary").trim(),
      hostVarText: getComputedStyle(de).getPropertyValue("--color-text-primary").trim(),
      hostVarFont: getComputedStyle(de).getPropertyValue("--font-sans").trim().slice(0, 90),
    },
    body: {
      bg: bodyBgHex,
      bgRaw: bodyCs.backgroundColor,
      color: hexOf(parseColor(bodyCs.color)),
      fontFamily: bodyCs.fontFamily.slice(0, 120),
      fontSize: parseFloat(bodyCs.fontSize) || 0,
      lineHeight: bodyCs.lineHeight,
      letterSpacing: bodyCs.letterSpacing,
    },
    doc: {
      scrollWidth: de.scrollWidth,
      clientWidth: de.clientWidth,
      scrollHeight: de.scrollHeight,
      clientHeight: de.clientHeight,
      overflowX: de.scrollWidth > de.clientWidth + 1 || body.scrollWidth > body.clientWidth + 1,
      overflowPx: docOverflowPx,
      bodyScrollWidth: body.scrollWidth,
      bodyClientWidth: body.clientWidth,
    },
    totals: {
      visibleElements: all.length,
      visibleTextElements: textElements,
      interactive,
      buttons,
      links,
      inputs,
      selects,
      textareas,
    },
    counts,
    chromaticAreaRatio: Number(Math.min(1, chromaticArea / Math.max(1, vw * vh)).toFixed(4)),
    fontHistogram,
    radiusHistogram,
    bgHistogram,
    textColorHistogram,
    borderColorHistogram,
    samples: {
      borderedCards: samples.borderedCards,
      pills: samples.pills,
      chromatic: samples.chromatic,
      shadows: samples.shadows,
      gradients: samples.gradients,
      ellipsized: samples.ellipsized,
      chromaticButtons: samples.chromaticButtons,
    },
    buttonLabels,
    overflowingElements: overflowEls.slice(0, 12),
    overflowingElementCount: overflowEls.length,
    clippedElements: clippedEls.slice(0, 8),
    clippedElementCount: clippedEls.length,
    fonts: { runtimeFontFaces, fontFamilies, externalResourceCount: externalResources.length, resourceCount: resources.length, externalResources: externalResources.slice(0, 8) },
    header: headerVisible
      ? {
          present: true,
          height: Math.round(hr.height),
          bg: hexOf(parseColor(hcs.backgroundColor)),
          borderBottom: `${hcs.borderBottomWidth} ${hcs.borderBottomStyle} ${hexOf(parseColor(hcs.borderBottomColor)) || hcs.borderBottomColor}`,
          desc: descOf(headerEl),
        }
      : { present: false },
    landmarks: { headings, activeTabs },
  };
}

function probeViewState(focusLabel) {
  const vw = innerWidth, vh = innerHeight;
  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const skipTags = /^(SCRIPT|STYLE|LINK|META|TITLE|HEAD|NOSCRIPT|TEMPLATE|BR|WBR|OPTION|OPTGROUP)$/;
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
    if (el.closest("[hidden]")) return false;
    if (r.bottom <= -3000 || r.top >= vh + 3000) return false;
    return true;
  };
  const descOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const cls = norm(typeof el.className === "string" ? el.className : el.getAttribute("class") || "").slice(0, 70);
    return (tag + (el.id ? "#" + el.id : "") + (cls ? "." + cls.split(" ").slice(0, 2).join(".") : "")).slice(0, 90);
  };
  const text = norm(document.body ? document.body.innerText : "");
  // Content text excludes transient status banners/toasts so action confirmations
  // ("Sent Stall Recovery Orchestrator.") never masquerade as a rendered view.
  const bannerEls = Array.from(
    document.querySelectorAll('[role="status"], [role="alert"], [class*="toast" i], .gobp-banner, .gobp-stall-banner')
  ).filter(isVisible);
  let contentText = text;
  for (const b of bannerEls) {
    const bt = norm(b.innerText);
    if (bt.length > 4) contentText = contentText.split(bt).join(" ");
  }
  contentText = norm(contentText);
  const dialogs = Array.from(
    document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open], .gobp-drawer, .gobp-inspector, [data-inspector], [data-drawer], [data-sheet]')
  ).filter(isVisible);
  const dialogInfo = dialogs.map((d) => {
    const r = d.getBoundingClientRect();
    return { desc: descOf(d), role: d.getAttribute("role") || "", label: (d.getAttribute("aria-label") || "").slice(0, 70), rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }, text: norm(d.innerText).slice(0, 120) };
  });
  const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,[role="heading"]')).filter(isVisible).map((e) => norm(e.innerText).slice(0, 70)).filter(Boolean).slice(0, 14);
  const tabPool = Array.from(document.querySelectorAll('[role="tab"], [aria-current], [aria-pressed], [data-tab], nav button, nav a, [class*="tab"]')).filter(isVisible);
  const activeEls = tabPool.filter((e) => e.getAttribute("aria-selected") === "true" || e.getAttribute("aria-current") === "true" || e.getAttribute("aria-current") === "page" || e.getAttribute("aria-pressed") === "true" || e.getAttribute("data-state") === "active" || e.getAttribute("data-active") === "true" || /(?:^|\s)(?:active|selected|is-active)(?:\s|$)/.test(String(e.className || "")));
  const activeTabs = [];
  for (const e of activeEls) {
    const t = norm(e.innerText || e.getAttribute("aria-label") || "").slice(0, 50);
    if (t && activeTabs.indexOf(t) === -1) activeTabs.push(t);
  }
  const candidatePool = Array.from(document.querySelectorAll('button, [role="tab"], [role="button"], [role="menuitem"], [role="option"], a[href]')).filter(isVisible);
  const tabCandidates = [];
  for (const e of candidatePool) {
    const t = norm(e.innerText || e.getAttribute("aria-label") || e.getAttribute("title") || "").slice(0, 40);
    if (!t || t.length > 34) continue;
    const role = e.getAttribute("role") || (e.tagName === "A" ? "link" : "button");
    const key = t + "|" + role;
    if (tabCandidates.some((c) => c.key === key)) continue;
    tabCandidates.push({ key, text: t, role, htmlFor: e.getAttribute("aria-controls") || "" });
  }
  const dialogText = dialogs.map((d) => d.innerText || "").join("\n");
  const chromeText = activeTabs.join(" | ") + " || " + headings.join(" | ");
  const dialogsVisible = dialogs.length > 0;

  const agents = /release coordinator|frontier qa orchestrator|test suite worker/i.test(contentText);
  const backlog = /harden stall detector tail reader|vm sign-in gate follow-up|spawn reviewer for pass 9/i.test(contentText);
  // When a modal/drawer is open, view signals are judged on the foreground surface so that
  // background content (e.g. the old stall banner behind a proof drawer) does not leak in.
  const surfaceText = dialogsVisible ? dialogText : contentText;
  const policyTerms = /(ralph loop|ralphLoop|qa pipeline|spawn policy|min rounds|minRounds|max iterations|maxIterations|minPassingScore|min passing score|trinity-8-12|frontier-11-15|fast-3-pass|required reviewers|reviewers|fail.?closed|handoff rule|require visual gate|requireVisualGate|unanimous pass|review policy)/i.test(surfaceText);
  const policy = policyTerms && (dialogsVisible || /(policy|review|inspector|rule)/i.test(chromeText) || /(ralph loop|qa pipeline|spawn policy|min rounds|max iterations|reviewers|minPassingScore)/i.test(surfaceText));
  // Strong evidence only: excludes the old in-page stall banner ("2 stalled (1 auto-recoverable, 1 human gate)")
  // and the "Stalled (2)" status filter pill so a real Stalls view/inspector is required.
  const stallTerms = /(hung tool|no heartbeat|orphaned subagent|uncorrelated spawn|repeated tool error|ralph loop stagnation|queue idle gap|dead relay|human gate \/ external block|context compaction|oversized transcript|mutual wait|stall findings|12 stall|stall taxonomy|stall audit|stalled agents|no stalled agents|stall inspector|recovery plan|recovery directive|stall recovery|resolution playbook|false positive guard|HUNG_TOOL_OR_COMMAND|HUMAN_GATE_OR_EXTERNAL_BLOCK|NO_HEARTBEAT_ACTIVE)/i.test(surfaceText);
  const stallChrome = /stall/i.test(chromeText) || /(stall|hung tool|human gate|recovery plan)/i.test(dialogText);
  const stalls = stallTerms && (stallChrome || /(findings|recovery plan|stall taxonomy|stall audit|12 stall modes|stall inspector|stall audit report)/i.test(surfaceText));
  const proof = /(metadata proof|definition hash|def sha-256|invocation proof|kill proof|proof packet|sha-256|parent lineage|agent proof)/i.test(surfaceText) && (dialogsVisible || /(proof|metadata|identity|inspector|details)/i.test(chromeText) || (/proof/i.test(activeTabs.join(" ")) && /(sha-256|hash|invocation|lineage)/i.test(surfaceText)));

  let focusScope = null;
  if (focusLabel) {
    const escaped = focusLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escaped, "i");
    const highlightedEls = Array.from(document.querySelectorAll('[aria-selected="true"], [aria-current], [aria-pressed="true"], [data-selected="true"], [data-active="true"], option:checked, [class*="selected"], [class*="active"]')).filter(isVisible);
    const highlighted = highlightedEls.map((e) => norm(e.innerText || e.getAttribute("aria-label") || e.value || "")).filter((t) => re.test(t)).slice(0, 4);
    focusScope = { label: focusLabel, mentioned: re.test(text), highlighted };
  }

  return {
    signals: { agents, backlog, proof, policy, stalls },
    dialogCount: dialogs.length,
    dialogs: dialogInfo,
    headings,
    activeTabs,
    tabCandidates: tabCandidates.slice(0, 32),
    buttonCount: candidatePool.length,
    focusScope,
    textLength: text.length,
    textSnippet: text.slice(0, 220),
  };
}

function pickInteractive(opts) {
  // opts: { pattern, flags, selector, prefer: "tab"|"dialog"|"overflow"|"button", tag }
  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const vw = innerWidth, vh = innerHeight;
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
    if (el.closest("[hidden]")) return false;
    if (r.bottom <= -3000 || r.top >= vh + 3000) return false;
    return true;
  };
  const re = opts.pattern ? new RegExp(opts.pattern, opts.flags || "i") : null;
  const selector = opts.selector || 'button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], a[href]';
  const pool = Array.from(document.querySelectorAll(selector)).filter(isVisible);
  const labelOf = (el) => norm(el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || "");
  let ranked;
  if (opts.prefer === "overflow") {
    const score = (el) => {
      let s = 0;
      const txt = labelOf(el);
      const aria = (el.getAttribute("aria-label") || "").toLowerCase();
      const title = (el.getAttribute("title") || "").toLowerCase();
      const haspop = (el.getAttribute("aria-haspopup") || "").toLowerCase();
      const cls = String(el.className || "").toLowerCase() + " " + (el.id || "").toLowerCase();
      const tid = (el.getAttribute("data-testid") || "").toLowerCase();
      if (haspop === "menu" || haspop === "true" || haspop === "listbox") s += 6;
      if (/overflow|kebab|more|options|menu|actions/.test(aria)) s += 5;
      if (/overflow|kebab|more|options|menu|actions/.test(title)) s += 4;
      if (/overflow|kebab|menu|more|ellipsis/.test(cls)) s += 4;
      if (/overflow|kebab|menu|more/.test(tid)) s += 4;
      if (/^[\u22ee\u2026\u22ef\u2807\u00b7\u2022\u22ee\u22f0\u22f1]{1,3}$/.test(txt)) s += 6;
      if (/^(more|more options|options|actions|menu|show more)$/i.test(txt)) s += 4;
      if (/^(\?|offline|dismiss|×|x|close)$/i.test(txt)) s -= 10;
      return s;
    };
    ranked = pool.map((el) => ({ el, score: score(el) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  } else {
    const inDialog = (el) => Boolean(el.closest('[role="dialog"], [aria-modal="true"], .gobp-drawer, .gobp-inspector, [data-inspector], [data-drawer]'));
    ranked = pool
      .filter((el) => (re ? re.test(labelOf(el)) : true))
      .map((el) => {
        const txt = labelOf(el);
        const role = el.getAttribute("role") || (el.tagName === "A" ? "link" : el.tagName === "BUTTON" ? "button" : "");
        let s = 0;
        if (role === "tab") s += 30;
        if (inDialog(el)) s += 18;
        if (opts.prefer === "dialog" && inDialog(el)) s += 20;
        if (opts.prefer === "tab" && role === "tab") s += 20;
        if (txt.length <= 28) s += 8;
        if (/^stalled\b/i.test(txt) && /\(\d+\)/.test(txt) && role !== "tab") s -= 6; // status filter pill, not a view tab
        const r = el.getBoundingClientRect();
        if (r.width * r.height > 90000) s -= 6;
        return { el, score: s };
      })
      .sort((a, b) => b.score - a.score);
  }
  document.querySelectorAll("[data-verify-pick]").forEach((e) => e.removeAttribute("data-verify-pick"));
  if (!ranked.length) {
    return {
      found: false,
      visibleLabels: pool.slice(0, 30).map((el) => labelOf(el).slice(0, 36)).filter(Boolean),
    };
  }
  const best = ranked[0].el;
  best.setAttribute("data-verify-pick", opts.tag || "pick");
  const r = best.getBoundingClientRect();
  return {
    found: true,
    score: ranked[0].score,
    candidateCount: ranked.length,
    desc: best.tagName.toLowerCase() + (best.id ? "#" + best.id : "") + (best.className ? "." + String(best.className).trim().split(/\s+/).slice(0, 2).join(".") : ""),
    text: labelOf(best).slice(0, 70),
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
  };
}

function detectMenu() {
  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const vw = innerWidth, vh = innerHeight;
  const skipTags = /^(SCRIPT|STYLE|LINK|META|TITLE|HEAD)$/;
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
    if (el.closest("[hidden]")) return false;
    return true;
  };
  const descOf = (el) => {
    const cls = norm(typeof el.className === "string" ? el.className : el.getAttribute("class") || "").slice(0, 70);
    return (el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (cls ? "." + cls.split(" ").slice(0, 2).join(".") : "")).slice(0, 90);
  };
  const parseColor = (s) => {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(String(s || "").trim());
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  };
  const hexOf = (c) => c ? "#" + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("") : "";
  const itemSel = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], button, a[href]';
  const explicit = Array.from(document.querySelectorAll('[role="menu"], [role="listbox"], [data-menu], [data-overflow-menu], .gobp-menu, .gobp-overflow-menu, .gobp-popover, .gobp-ac-popup')).filter(isVisible);
  const containers = [];
  for (const el of explicit) {
    const items = Array.from(el.querySelectorAll(itemSel)).filter(isVisible);
    if (items.length >= 1) containers.push({ el, items, kind: "explicit" });
  }
  if (!containers.length) {
    const all = Array.from(document.querySelectorAll("div, ul, nav, section, aside")).filter(isVisible);
    for (const el of all) {
      const cs = getComputedStyle(el);
      if (!/absolute|fixed/.test(cs.position)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 90 || r.height < 44 || r.width > vw * 0.96 || r.height > vh * 0.96) continue;
      if (r.top < 0 || r.left < 0) continue;
      const items = Array.from(el.querySelectorAll(itemSel)).filter(isVisible);
      if (items.length < 2) continue;
      // avoid matching the whole drawer/dialog or the composer autocomplete wrapper
      if (items.length > 24) continue;
      const z = parseInt(cs.zIndex || "0", 10) || 0;
      containers.push({ el, items, kind: z >= 5 ? "heuristic-z" : "heuristic" });
    }
  }
  if (!containers.length) return { open: false };
  containers.sort((a, b) => b.items.length - a.items.length);
  const best = containers[0];
  const el = best.el;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const items = best.items.slice(0, 16).map((it) => {
    const ir = it.getBoundingClientRect();
    const ics = getComputedStyle(it);
    const label = norm(it.innerText || it.getAttribute("aria-label") || "").slice(0, 48);
    const iconSvg = it.querySelectorAll("svg, img").length;
    const hasChevron = it.querySelectorAll('[class*="chevron"], [class*="caret"], [class*="arrow"]').length > 0 || /[›»>]\s*$/.test(label) || Boolean(it.querySelector('svg:last-child'));
    return {
      label,
      h: Math.round(ir.height),
      w: Math.round(ir.width),
      bg: hexOf(parseColor(ics.backgroundColor)),
      color: hexOf(parseColor(ics.color)),
      fontSize: Math.round((parseFloat(ics.fontSize) || 0) * 10) / 10,
      padLeft: Math.round(parseFloat(ics.paddingLeft) || 0),
      borderWidth: ics.borderTopWidth,
      iconCount: iconSvg,
      hasChevron,
      role: it.getAttribute("role") || it.tagName.toLowerCase(),
    };
  });
  const hrCount = Array.from(el.querySelectorAll("hr")).filter(isVisible).length;
  const separators = hrCount + Array.from(el.querySelectorAll("div, li")).filter((d) => {
    if (!isVisible(d)) return false;
    const dr = d.getBoundingClientRect();
    return dr.height > 0 && dr.height <= 2 && dr.width >= r.width * 0.5 && parseColor(getComputedStyle(d).backgroundColor)?.a > 0.05;
  }).length;
  const heights = items.map((i) => i.h).filter((h) => h > 0);
  const avgH = heights.length ? Math.round(heights.reduce((a, b) => a + b, 0) / heights.length) : 0;
  return {
    open: true,
    kind: best.kind,
    desc: descOf(el),
    role: el.getAttribute("role") || "",
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    bg: hexOf(parseColor(cs.backgroundColor)),
    border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${hexOf(parseColor(cs.borderTopColor)) || cs.borderTopColor}`,
    radius: Math.round(parseFloat(cs.borderTopLeftRadius) || 0),
    boxShadow: cs.boxShadow && cs.boxShadow !== "none" ? cs.boxShadow.slice(0, 110) : "none",
    padding: `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
    itemCount: best.items.length,
    avgItemHeight: avgH,
    separators,
    items,
    itemFontSizes: Array.from(new Set(items.map((i) => i.fontSize))),
    itemsWithIcon: items.filter((i) => i.iconCount > 0).length,
    itemsWithChevron: items.filter((i) => i.hasChevron).length,
  };
}

function composerState() {
  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const vh = innerHeight;
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
    if (el.closest("[hidden]")) return false;
    return true;
  };
  const parseColor = (s) => {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(String(s || "").trim());
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  };
  const hexOf = (c) => c ? "#" + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("") : "";
  const descOf = (el) => {
    const cls = norm(typeof el.className === "string" ? el.className : el.getAttribute("class") || "").slice(0, 70);
    return (el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (cls ? "." + cls.split(" ").slice(0, 2).join(".") : "")).slice(0, 90);
  };
  const fieldPool = Array.from(
    document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"], input[placeholder], input[type="text"], input:not([type])')
  ).filter(isVisible);
  const fieldScore = (el) => {
    const tag = el.tagName;
    const hint = (el.getAttribute("placeholder") || "") + " " + (el.getAttribute("aria-label") || "");
    let s = 0;
    if (tag === "TEXTAREA") s += 40;
    if (el.getAttribute("contenteditable") === "true") s += 30;
    if (el.getAttribute("role") === "textbox" || el.getAttribute("role") === "combobox") s += 20;
    if (/filter|search|find/i.test(hint) || el.type === "search") s -= 60;
    if (/message|prompt|composer|reply|ask|type|\[ or \{/i.test(hint)) s += 18;
    const r = el.getBoundingClientRect();
    if (r.bottom > vh - 240) s += 8;
    try {
      if (el.closest('[class*="composer" i], [data-composer]')) s += 12;
    } catch (e) {}
    return s;
  };
  fieldPool.sort((a, b) => fieldScore(b) - fieldScore(a));
  const field = fieldPool.length && fieldScore(fieldPool[0]) > -10 ? fieldPool[0] : null;
  const buttons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible);
  const labelOf = (b) => norm(b.innerText || b.getAttribute("aria-label") || b.getAttribute("title") || "");
  const launcherRe = /\b(composer|reply|new message|write a message|send a message|new prompt|start a (chat|message|prompt)|open composer|message)\b/i;
  const launchers = buttons
    .filter((b) => {
      const l = labelOf(b);
      return l.length > 0 && l.length <= 34 && launcherRe.test(l) && !/chronicle writer|writer/i.test(l);
    })
    .slice(0, 6)
    .map((b) => ({ text: labelOf(b).slice(0, 40), desc: descOf(b), aria: (b.getAttribute("aria-label") || "").slice(0, 50) }));
  if (!field) {
    return { visible: false, fieldCount: 0, launchers, launcherLabels: buttons.map(labelOf).filter(Boolean).slice(0, 24) };
  }
  const container = field.closest('section, form, footer, [class*="composer" i], [data-composer], [class*="dock" i]') || field.parentElement;
  const cr = container ? container.getBoundingClientRect() : null;
  const ccs = container ? getComputedStyle(container) : null;
  const fr = field.getBoundingClientRect();
  const containerButtons = container ? Array.from(container.querySelectorAll('button, [role="button"], select')).filter(isVisible) : [];
  const containerLabels = containerButtons.map((b) => labelOf(b)).filter(Boolean).slice(0, 24);
  const fieldCs = getComputedStyle(field);
  return {
    visible: true,
    desc: descOf(field),
    placeholder: (field.getAttribute("placeholder") || "").slice(0, 80),
    fieldHeight: Math.round(fr.height),
    fieldBottomGap: Math.round(vh - fr.bottom),
    container: container
      ? {
          desc: descOf(container),
          height: Math.round(cr.height),
          top: Math.round(cr.top),
          bg: hexOf(parseColor(ccs.backgroundColor)),
          borderTop: `${ccs.borderTopWidth} ${ccs.borderTopStyle} ${hexOf(parseColor(ccs.borderTopColor)) || ccs.borderTopColor}`,
          padding: `${ccs.paddingTop} ${ccs.paddingRight} ${ccs.paddingBottom} ${ccs.paddingLeft}`,
        }
      : null,
    controlCount: containerButtons.length,
    controlLabels: containerLabels,
    fieldFontSize: Math.round((parseFloat(fieldCs.fontSize) || 0) * 10) / 10,
    launchers,
  };
}

// ---------------------------------------------------------------------------
// Monitors, interaction helpers, scenario runner
// ---------------------------------------------------------------------------

function newBucket() {
  return {
    consoleErrors: [],
    consoleWarnings: 0,
    pageErrors: [],
    cspViolations: [],
    seenCsp: new Set(),
    cspConsole: [],
    externalRequests: [],
    failedRequests: [],
  };
}

function mergeBucket(target, src) {
  for (const e of src.consoleErrors) if (!target.consoleErrors.includes(e)) target.consoleErrors.push(e);
  target.consoleWarnings += src.consoleWarnings;
  for (const e of src.pageErrors) if (!target.pageErrors.includes(e)) target.pageErrors.push(e);
  for (const e of src.cspViolations) {
    const k = JSON.stringify(e);
    if (!target.seenCsp.has(k)) {
      target.seenCsp.add(k);
      target.cspViolations.push(e);
    }
  }
  for (const e of src.cspConsole) if (!target.cspConsole.includes(e)) target.cspConsole.push(e);
  for (const e of src.externalRequests) if (!target.externalRequests.includes(e)) target.externalRequests.push(e);
  for (const e of src.failedRequests) target.failedRequests.push(e);
}

function attachMonitors(page, baseOrigin, bucket) {
  page.on("console", (m) => {
    const t = m.text();
    if (m.type() === "error") {
      bucket.consoleErrors.push(t.slice(0, 400));
      if (/content security policy|csp|refused to/i.test(t)) bucket.cspConsole.push(t.slice(0, 400));
    } else if (m.type() === "warning") {
      bucket.consoleWarnings++;
    }
  });
  page.on("pageerror", (e) => {
    const s = String((e && e.stack) || e);
    bucket.pageErrors.push(s.split("\n").slice(0, 2).join(" | ").slice(0, 400));
  });
  page.on("request", (req) => {
    const u = req.url();
    if (u.startsWith("data:") || u.startsWith("blob:") || u.startsWith("about:")) return;
    try {
      if (new URL(u).origin !== baseOrigin) bucket.externalRequests.push(u.slice(0, 240));
    } catch {
      bucket.externalRequests.push(u.slice(0, 240));
    }
  });
  page.on("requestfailed", (req) => {
    const u = req.url();
    if (u.startsWith("data:") || u.startsWith("blob:")) return;
    bucket.failedRequests.push({ url: u.slice(0, 200), error: (req.failure() && req.failure().errorText) || "" });
  });
  page.on("websocket", (ws) => bucket.externalRequests.push("ws:" + ws.url().slice(0, 200)));
}

async function harvestCsp(page, bucket) {
  for (const f of page.frames()) {
    try {
      const violations = await f.evaluate(() => window.__cspViolations || []);
      for (const v of violations) {
        const k = JSON.stringify(v);
        if (!bucket.seenCsp.has(k)) {
          bucket.seenCsp.add(k);
          bucket.cspViolations.push(v);
        }
      }
    } catch {
      /* detached or inaccessible frame */
    }
  }
}

async function hostSummary(page) {
  try {
    return await page.evaluate(() => (window.__host ? window.__host.getSummary() : null));
  } catch {
    return null;
  }
}

function toolCalled(summary, name) {
  return Boolean(summary && summary.toolCalls.some((c) => c.name === name));
}

function summarizeHost(host) {
  if (!host) return null;
  return {
    state: host.state,
    toolCalls: host.toolCalls.map((c) => {
      let argsText = "";
      try {
        argsText = JSON.stringify(c.args ?? {});
      } catch {
        argsText = "{}";
      }
      if (argsText.length > 180) argsText = argsText.slice(0, 177) + "...";
      return { name: c.name, args: argsText };
    }),
    unknownTools: host.unknownTools,
    messageCount: host.messages.length,
    contextUpdates: host.contextUpdates,
    openLinks: host.openLinks,
    toggleAuxPane: host.toggleAuxPane,
    requests: host.requests,
  };
}

async function waitForAppReady(page, frame, extraMs = 450) {
  await page.waitForFunction(() => window.__host && window.__host.state && window.__host.state.toolResultSent === true, null, {
    timeout: 15000,
  });
  await frame
    .waitForFunction(
      () => {
        const t = document.body ? document.body.innerText || "" : "";
        return /(release coordinator|frontier qa orchestrator|test suite worker|harden stall detector|trinity|ralph|stall)/i.test(t);
      },
      null,
      { timeout: 12000 },
    )
    .catch(() => {});
  await page.waitForTimeout(extraMs);
}

async function clickStamped(frame, tag) {
  const sel = `[data-verify-pick="${tag}"]`;
  const loc = frame.locator(sel).first();
  try {
    await loc.click({ timeout: 1800 });
    return true;
  } catch {
    return await frame
      .evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return false;
        el.click();
        return true;
      }, sel)
      .catch(() => false);
  }
}

async function clearStamps(frame) {
  await frame
    .evaluate(() => {
      document.querySelectorAll("[data-verify-pick]").forEach((e) => e.removeAttribute("data-verify-pick"));
    })
    .catch(() => {});
}

async function pickAndClick(frame, opts) {
  let info;
  try {
    info = await frame.evaluate(pickInteractive, opts);
  } catch (error) {
    return { clicked: false, info: null, error: String(error).slice(0, 200) };
  }
  if (!info.found) return { clicked: false, info };
  const clicked = await clickStamped(frame, opts.tag || "pick");
  await clearStamps(frame);
  return { clicked, info };
}

async function clickAgentRow(frame, label) {
  const tag = "agent-row";
  let info;
  try {
    info = await frame.evaluate(
      ({ label, tag }) => {
        const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
        const vh = innerHeight;
        const isVisible = (el) => {
          if (!el || el.nodeType !== 1) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) return false;
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
          if (el.closest("[hidden]")) return false;
          if (r.bottom <= -3000 || r.top >= vh + 3000) return false;
          return true;
        };
        const els = Array.from(
          document.querySelectorAll('button, [role="button"], [role="treeitem"], [role="listitem"], a[href], [tabindex]'),
        ).filter(isVisible);
        const matches = els.filter((el) => norm(el.innerText).includes(label));
        const ranked = matches
          .map((el) => {
            const txt = norm(el.innerText);
            const cls = String(el.className || "");
            const r = el.getBoundingClientRect();
            let s = 0;
            if (/gobp-node-title-btn/.test(cls)) s += 60;
            if (el.getAttribute("role") === "treeitem") s += 30;
            if (el.tagName === "BUTTON") s += 12;
            if (txt === label) s += 15;
            else if (txt.length <= label.length + 30) s += 8;
            if (/gobp-node-actions/.test(cls)) s -= 40;
            const area = r.width * r.height;
            if (area < 32000) s += 4;
            else if (area > 140000) s -= 8;
            return { el, s };
          })
          .sort((a, b) => b.s - a.s);
        if (!ranked.length) {
          return {
            found: false,
            visibleLabels: els.map((e) => norm(e.innerText || e.getAttribute("aria-label") || "").slice(0, 36)).filter(Boolean).slice(0, 26),
          };
        }
        document.querySelectorAll("[data-verify-pick]").forEach((e) => e.removeAttribute("data-verify-pick"));
        const best = ranked[0].el;
        best.setAttribute("data-verify-pick", tag);
        const r = best.getBoundingClientRect();
        const cls = String(best.className || "")
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .join(".");
        return {
          found: true,
          score: ranked[0].s,
          candidateCount: ranked.length,
          desc: best.tagName.toLowerCase() + (best.id ? "#" + best.id : "") + (cls ? "." + cls : ""),
          text: norm(best.innerText).slice(0, 80),
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        };
      },
      { label, tag },
    );
  } catch (error) {
    return { clicked: false, info: null, error: String(error).slice(0, 200) };
  }
  if (!info.found) return { clicked: false, info };
  const clicked = await clickStamped(frame, tag);
  await clearStamps(frame);
  return { clicked, info };
}

async function openProofFlow(frame, page, agentLabel) {
  const steps = [];
  let summary = await hostSummary(page);
  let state = await frame.evaluate(probeViewState, agentLabel);
  if (state.signals.proof && toolCalled(summary, "app_get_agent_proof")) {
    return { opened: true, via: "initial", proofToolCalled: true, steps, state };
  }
  const row = await clickAgentRow(frame, agentLabel);
  steps.push({ action: "click-agent-row", ...row });
  await page.waitForTimeout(500);
  summary = await hostSummary(page);
  state = await frame.evaluate(probeViewState, agentLabel);
  if (state.signals.proof) {
    return { opened: true, via: "row-click", proofToolCalled: toolCalled(summary, "app_get_agent_proof"), steps, state };
  }
  const c1 = await pickAndClick(frame, {
    pattern: "^(proof|proof\\s*&?\\s*(policy|details)?|inspect proof|view proof|open proof|overview|details)$",
    flags: "i",
    prefer: "tab",
    tag: "proof-tab",
  });
  steps.push({ action: "click-proof-control", ...c1 });
  await page.waitForTimeout(500);
  summary = await hostSummary(page);
  state = await frame.evaluate(probeViewState, agentLabel);
  if (state.signals.proof) {
    return { opened: true, via: "proof-tab", proofToolCalled: toolCalled(summary, "app_get_agent_proof"), steps, state };
  }
  const c2 = await pickAndClick(frame, { pattern: "\\bproof\\b", flags: "i", prefer: "tab", tag: "proof-tab2" });
  steps.push({ action: "click-proof-control-2", ...c2 });
  await page.waitForTimeout(500);
  summary = await hostSummary(page);
  state = await frame.evaluate(probeViewState, agentLabel);
  return {
    opened: state.signals.proof,
    via: state.signals.proof ? "proof-tab2" : "none",
    proofToolCalled: toolCalled(summary, "app_get_agent_proof"),
    steps,
    state,
  };
}

async function openPolicyFlow(frame, page, focusLabel) {
  const steps = [];
  let state = await frame.evaluate(probeViewState, focusLabel);
  const direct = state.signals.policy;
  if (!direct) {
    const c = await pickAndClick(frame, {
      pattern: "^(review\\s+)?policy\\b",
      flags: "i",
      prefer: "tab",
      tag: "policy-tab",
    });
    steps.push({ action: "click-policy-tab", ...c });
    await page.waitForTimeout(500);
    state = await frame.evaluate(probeViewState, focusLabel);
  }
  return {
    opened: state.signals.policy,
    direct,
    via: direct ? "route" : state.signals.policy ? "tab-click" : "none",
    steps,
    state,
  };
}

async function openStallsFlow(frame, page) {
  const steps = [];
  let state = await frame.evaluate(probeViewState, null);
  const direct = state.signals.stalls;
  if (direct) return { opened: true, direct: true, via: "route", steps, state };

  const c1 = await pickAndClick(frame, {
    pattern: "^(stalls?|stalled(\\s+agents?)?)(\\s*\\(\\d+\\))?$",
    flags: "i",
    prefer: "tab",
    tag: "stalls-tab",
  });
  steps.push({ action: "click-stalls-tab", ...c1 });
  await page.waitForTimeout(500);
  state = await frame.evaluate(probeViewState, null);
  if (state.signals.stalls) return { opened: true, direct: false, via: "stalls-tab", steps, state };

  const c2 = await pickAndClick(frame, { pattern: "\\bstalls?\\b", flags: "i", tag: "stalls-any" });
  steps.push({ action: "click-stalls-any", ...c2 });
  await page.waitForTimeout(500);
  state = await frame.evaluate(probeViewState, null);
  if (state.signals.stalls) return { opened: true, direct: false, via: "stalls-any", steps, state };

  const c3 = await pickAndClick(frame, {
    pattern: "inspect 12 modes|inspect stalls|view stalls|open stalls|show stalls|stall details|stall inspector|detect stalls|12 modes",
    flags: "i",
    tag: "stalls-inspect",
  });
  steps.push({ action: "click-stalls-inspect", ...c3 });
  await page.waitForTimeout(550);
  state = await frame.evaluate(probeViewState, null);
  return { opened: state.signals.stalls, direct: false, via: state.signals.stalls ? "inspect-control" : "none", steps, state };
}

async function openComposerFlow(frame, page) {
  const steps = [];
  let state = await frame.evaluate(composerState);
  if (!state.visible) {
    const c = await pickAndClick(frame, {
      pattern: "composer|reply|new message|write|send a message|new prompt|ask",
      flags: "i",
      tag: "composer-launch",
    });
    steps.push({ action: "click-composer-launcher", ...c });
    await page.waitForTimeout(450);
    state = await frame.evaluate(composerState);
  }
  if (state.visible) {
    try {
      const field = frame.locator('textarea:visible, [contenteditable="true"]:visible, [role="textbox"]:visible').first();
      await field.click({ timeout: 1500 });
      steps.push({ action: "focus-composer-field", clicked: true });
      await page.waitForTimeout(300);
      state = await frame.evaluate(composerState);
    } catch (error) {
      steps.push({ action: "focus-composer-field", clicked: false, error: String(error).slice(0, 120) });
    }
  }
  return { opened: state.visible, state, steps };
}

async function openOverflowFlow(frame, page, agentLabel) {
  const steps = [];
  const tryOnce = async (phase) => {
    const pick = await pickAndClick(frame, {
      prefer: "overflow",
      tag: "overflow",
      selector: 'button, [role="button"], [role="tab"], [role="menuitem"]',
    });
    steps.push({ phase, action: "click-overflow-trigger", ...pick });
    if (!pick.clicked) return { opened: false };
    await page.waitForTimeout(400);
    const menu = await frame.evaluate(detectMenu);
    return { opened: menu.open, menu, trigger: pick.info };
  };
  let res = await tryOnce("initial");
  if (res.opened) return { reachable: true, via: "initial", steps, menu: res.menu, trigger: res.trigger };
  const row = await clickAgentRow(frame, agentLabel);
  steps.push({ action: "click-agent-row", ...row });
  await page.waitForTimeout(500);
  res = await tryOnce("inspector-open");
  if (res.opened) return { reachable: true, via: "inspector-open", steps, menu: res.menu, trigger: res.trigger };
  return { reachable: false, via: "none", steps, menu: null, trigger: res.trigger || null };
}

const SCENE_FOR_VIEW = {
  agents: "agents",
  proof: "agents",
  backlog: "backlog",
  policy: "policy",
  stalls: "stalls",
  composer: "agents",
  overflow: "agents",
};

const SIZE_SIDE = { name: "380x820", width: 380, height: 820, mode: "aux_pane" };
const SIZE_GLOBAL = { name: "1280x800", width: 1280, height: 800, mode: "global" };
const SIZE_COMPACT = { name: "320x820", width: 320, height: 820, mode: "aux_pane" };

function buildScenarioList() {
  const list = [];
  for (const view of ["agents", "proof", "backlog", "policy", "stalls", "composer"]) {
    for (const size of [SIZE_SIDE, SIZE_GLOBAL]) {
      for (const theme of ["dark", "light"]) {
        list.push({ group: "matrix", view, scene: SCENE_FOR_VIEW[view], size, theme, mode: size.mode, shots: true });
      }
    }
  }
  for (const [size, theme] of [
    [SIZE_SIDE, "dark"],
    [SIZE_SIDE, "light"],
    [SIZE_GLOBAL, "dark"],
  ]) {
    list.push({ group: "overflow", view: "overflow", scene: "agents", size, theme, mode: size.mode, shots: true, conditional: true });
  }
  for (const view of ["agents", "proof", "backlog", "policy", "stalls"]) {
    for (const theme of ["dark", "light"]) {
      list.push({ group: "compact", view, scene: SCENE_FOR_VIEW[view], size: SIZE_COMPACT, theme, mode: "aux_pane", shots: true });
    }
  }
  return list;
}

async function runScenario(browser, baseUrl, sc) {
  const bucket = newBucket();
  const shotName = `${sc.view}-${sc.size.name}-${sc.theme}.png`;
  const context = await browser.newContext({
    viewport: { width: sc.size.width, height: sc.size.height },
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: sc.theme,
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
  });
  await context.addInitScript(CSP_INIT);
  await context.addInitScript(PROBE_INIT);
  const page = await context.newPage();
  attachMonitors(page, baseUrl, bucket);
  const result = {
    group: sc.group,
    view: sc.view,
    scene: sc.scene,
    size: sc.size.name,
    viewport: { width: sc.size.width, height: sc.size.height },
    theme: sc.theme,
    mode: sc.mode,
    screenshot: null,
    interaction: null,
    probe: null,
    composer: null,
    menu: null,
    audit: null,
    host: null,
    appProbe: null,
    metrics: null,
    error: null,
  };
  try {
    const url = `${baseUrl}/host?mode=${sc.mode}&theme=${sc.theme}&scene=${encodeURIComponent(sc.scene)}`;
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const frameHandle = await page.locator("#app-frame").elementHandle({ timeout: 10000 });
    const frame = await frameHandle.contentFrame();
    if (!frame) throw new Error("iframe contentFrame() returned null");
    await waitForAppReady(page, frame, 500);
    const focusLabel = sc.scene === "policy" ? "Frontier QA Orchestrator" : null;

    if (sc.view === "proof") {
      result.interaction = await openProofFlow(frame, page, "Test Suite Worker");
    } else if (sc.view === "policy") {
      result.interaction = await openPolicyFlow(frame, page, focusLabel);
    } else if (sc.view === "stalls") {
      result.interaction = await openStallsFlow(frame, page);
    } else if (sc.view === "composer") {
      result.interaction = await openComposerFlow(frame, page);
    } else if (sc.view === "overflow") {
      result.interaction = await openOverflowFlow(frame, page, "Test Suite Worker");
    }
    await page.waitForTimeout(300);

    const audit = await frame.evaluate(pageAudit);
    const probe = await frame.evaluate(probeViewState, sc.scene === "policy" ? "Frontier QA Orchestrator" : null);
    const composer = await frame.evaluate(composerState);
    let menu = null;
    if (sc.view === "overflow" && result.interaction && result.interaction.reachable) {
      menu = await frame.evaluate(detectMenu);
    }
    await frame
      .evaluate(() => {
        try {
          if (document.activeElement && typeof document.activeElement.blur === "function") document.activeElement.blur();
        } catch (e) {}
        document.querySelectorAll("[data-verify-pick]").forEach((e) => e.removeAttribute("data-verify-pick"));
      })
      .catch(() => {});
    const host = await hostSummary(page);
    const appProbe = await frame.evaluate(() => window.__probe || null).catch(() => null);
    await harvestCsp(page, bucket);

    result.probe = probe;
    result.composer = composer;
    result.menu = menu;
    result.audit = audit;
    result.host = summarizeHost(host);
    result.appProbe = appProbe;

    const isOverflow = sc.view === "overflow";
    const shouldShoot = sc.shots && (!sc.conditional || (isOverflow ? Boolean(result.interaction && result.interaction.reachable) : true));
    if (shouldShoot) {
      const shotPath = path.join(SHOTS_DIR, shotName);
      await page.screenshot({ path: shotPath, animations: "disabled", caret: "hide", fullPage: false });
      result.screenshot = {
        name: shotName,
        path: `verification/screenshots/${BASELINE_MODE ? "baseline/" : ""}${shotName}`,
        bytes: fs.statSync(shotPath).size,
        width: sc.size.width,
        height: sc.size.height,
        viewport: sc.size.name,
      };
    }
    result.metrics = {
      consoleErrors: bucket.consoleErrors.slice(),
      consoleWarnings: bucket.consoleWarnings,
      pageErrors: bucket.pageErrors.slice(),
      cspViolations: bucket.cspViolations.slice(),
      cspConsoleMessages: bucket.cspConsole.slice(),
      externalRequests: bucket.externalRequests.slice(),
      failedRequests: bucket.failedRequests.slice(),
      docOverflowX: Boolean(audit && audit.doc && audit.doc.overflowX),
      docOverflowPx: audit && audit.doc ? audit.doc.overflowPx : 0,
      overflowingElementCount: audit ? audit.overflowingElementCount : 0,
    };
  } catch (error) {
    result.error = error instanceof Error ? `${error.message}` : String(error);
    try {
      await harvestCsp(page, bucket);
    } catch {
      /* ignore */
    }
    result.metrics = {
      consoleErrors: bucket.consoleErrors.slice(),
      consoleWarnings: bucket.consoleWarnings,
      pageErrors: bucket.pageErrors.slice(),
      cspViolations: bucket.cspViolations.slice(),
      cspConsoleMessages: bucket.cspConsole.slice(),
      externalRequests: bucket.externalRequests.slice(),
      failedRequests: bucket.failedRequests.slice(),
      docOverflowX: null,
      docOverflowPx: null,
      overflowingElementCount: null,
    };
  } finally {
    await context.close().catch(() => {});
  }
  return { result, bucket };
}

// ---------------------------------------------------------------------------
// Quick checks: routing, theme switch, opaque sandbox
// ---------------------------------------------------------------------------

async function runRoutingCheck(browser, baseUrl, sceneName, expected) {
  const bucket = newBucket();
  const context = await browser.newContext({
    viewport: { width: 380, height: 820 },
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "dark",
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
  });
  await context.addInitScript(CSP_INIT);
  await context.addInitScript(PROBE_INIT);
  const page = await context.newPage();
  attachMonitors(page, baseUrl, bucket);
  const out = { scene: sceneName, expected, ok: false, error: null, signals: null, activeTabs: [], headings: [], toolCalls: [] };
  try {
    await page.goto(`${baseUrl}/host?mode=aux_pane&theme=dark&scene=${encodeURIComponent(sceneName)}`, { waitUntil: "domcontentloaded" });
    const frameHandle = await page.locator("#app-frame").elementHandle({ timeout: 10000 });
    const frame = await frameHandle.contentFrame();
    if (!frame) throw new Error("no content frame");
    await waitForAppReady(page, frame, 500);
    // Give async view loaders (policy/stalls) a brief window to land.
    if (expected === "policy" || expected === "stalls") {
      await page
        .waitForFunction(
          () => {
            const s = window.__host.getSummary();
            return s.toolCalls.some((c) => c.name === "app_get_review_settings" || c.name === "app_detect_stalls");
          },
          null,
          { timeout: 1500 },
        )
        .catch(() => {});
      await page.waitForTimeout(350);
    }
    const probe = await frame.evaluate(probeViewState, expected === "policy" ? "Frontier QA Orchestrator" : null);
    const host = await hostSummary(page);
    await harvestCsp(page, bucket);
    out.signals = probe.signals;
    out.activeTabs = probe.activeTabs;
    out.headings = probe.headings;
    out.dialogs = probe.dialogCount;
    out.toolCalls = host ? host.toolCalls.map((c) => c.name) : [];
    out.textSnippet = probe.textSnippet;
    const activeBacklog = probe.activeTabs.some((t) => /backlog/i.test(t));
    const activeAgents = probe.activeTabs.some((t) => /agent|orchestrator/i.test(t)) && !activeBacklog;
    if (expected === "agents") out.ok = probe.signals.agents && !probe.signals.backlog && !activeBacklog;
    else if (expected === "backlog") out.ok = probe.signals.backlog && (probe.activeTabs.length === 0 || activeBacklog);
    else if (expected === "policy") out.ok = probe.signals.policy;
    else if (expected === "stalls") out.ok = probe.signals.stalls;
    else if (expected === "agentsNoPolicy") out.ok = probe.signals.agents && !probe.signals.policy && !probe.signals.stalls;
    out.activeAgents = activeAgents;
  } catch (error) {
    out.error = error instanceof Error ? error.message : String(error);
  } finally {
    await context.close().catch(() => {});
  }
  return { out, bucket };
}

async function runThemeSwitchCheck(browser, baseUrl) {
  const bucket = newBucket();
  const context = await browser.newContext({
    viewport: { width: 380, height: 820 },
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "dark",
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
  });
  await context.addInitScript(CSP_INIT);
  await context.addInitScript(PROBE_INIT);
  const page = await context.newPage();
  attachMonitors(page, baseUrl, bucket);
  const out = { ok: false, before: null, after: null, error: null };
  try {
    await page.goto(`${baseUrl}/host?mode=aux_pane&theme=dark&scene=agents`, { waitUntil: "domcontentloaded" });
    const frameHandle = await page.locator("#app-frame").elementHandle({ timeout: 10000 });
    const frame = await frameHandle.contentFrame();
    if (!frame) throw new Error("no content frame");
    await waitForAppReady(page, frame, 400);
    const read = () =>
      frame.evaluate(() => ({
        attr: document.documentElement.getAttribute("data-theme") || "",
        bodyBg: getComputedStyle(document.body).backgroundColor,
        shellBg: document.querySelector("#app") ? getComputedStyle(document.querySelector("#app")).backgroundColor : null,
        hostVarBg: getComputedStyle(document.documentElement).getPropertyValue("--color-background-primary").trim(),
      }));
    out.before = await read();
    await page.evaluate(() => window.__host.setTheme("light"));
    await page.waitForTimeout(450);
    out.after = await read();
    await harvestCsp(page, bucket);
    out.ok = out.before.attr === "dark" && out.after.attr === "light" && out.before.bodyBg !== out.after.bodyBg && out.after.hostVarBg.toLowerCase() === "#ffffff";
  } catch (error) {
    out.error = error instanceof Error ? error.message : String(error);
  } finally {
    await context.close().catch(() => {});
  }
  return { out, bucket };
}

async function runOpaqueCheck(browser, baseUrl) {
  const bucket = newBucket();
  const context = await browser.newContext({
    viewport: { width: 380, height: 820 },
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "dark",
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
  });
  await context.addInitScript(CSP_INIT);
  await context.addInitScript(PROBE_INIT);
  const page = await context.newPage();
  attachMonitors(page, baseUrl, bucket);
  const out = {
    ok: false,
    rendered: false,
    error: null,
    origin: null,
    storageProbe: null,
    appProbe: null,
    textSnippet: "",
    docOverflowX: null,
    overflowingElementCount: null,
    consoleErrors: [],
    pageErrors: [],
    cspViolations: [],
    externalRequests: [],
  };
  try {
    await page.goto(`${baseUrl}/host?mode=aux_pane&theme=dark&scene=agents&sandbox=opaque`, { waitUntil: "domcontentloaded" });
    const frameHandle = await page.locator("#app-frame").elementHandle({ timeout: 10000 });
    const frame = await frameHandle.contentFrame();
    if (!frame) throw new Error("no content frame");
    const sandbox = await page.evaluate(() => document.getElementById("app-frame")?.getAttribute("sandbox") || "");
    out.sandbox = sandbox;
    await waitForAppReady(page, frame, 500);
    const audit = await frame.evaluate(pageAudit);
    const probe = await frame.evaluate(probeViewState, null);
    const storageProbe = await frame.evaluate(() => {
      const info = { origin: null, locationOrigin: null, opfsAvailable: false, localStorageAccessible: false, localStorageError: null, indexedDbAvailable: false };
      try {
        info.origin = String(self.origin);
      } catch (e) {}
      try {
        info.locationOrigin = String(location.origin);
      } catch (e) {}
      try {
        info.opfsAvailable = Boolean(navigator.storage && typeof navigator.storage.getDirectory === "function");
      } catch (e) {}
      try {
        void window.localStorage;
        info.localStorageAccessible = true;
      } catch (e) {
        info.localStorageError = e && e.name ? e.name : String(e);
      }
      try {
        info.indexedDbAvailable = Boolean(window.indexedDB && typeof window.indexedDB.open === "function");
      } catch (e) {}
      return info;
    });
    const appProbe = await frame.evaluate(() => window.__probe || null).catch(() => null);
    await harvestCsp(page, bucket);
    out.rendered = Boolean(probe.signals.agents || (audit.totals && audit.totals.interactive > 0 && probe.textLength > 40));
    out.origin = storageProbe.origin;
    out.storageProbe = storageProbe;
    out.appProbe = appProbe;
    out.textSnippet = probe.textSnippet;
    out.signals = probe.signals;
    out.docOverflowX = Boolean(audit.doc && audit.doc.overflowX);
    out.overflowingElementCount = audit.overflowingElementCount;
    out.consoleErrors = bucket.consoleErrors.slice();
    out.pageErrors = bucket.pageErrors.slice();
    out.cspViolations = bucket.cspViolations.slice();
    out.externalRequests = bucket.externalRequests.slice();
    out.ok =
      out.rendered &&
      out.origin === "null" &&
      out.consoleErrors.length === 0 &&
      out.pageErrors.length === 0 &&
      out.cspViolations.length === 0 &&
      out.externalRequests.length === 0 &&
      Boolean(appProbe) &&
      appProbe.opfs === 0 &&
      appProbe.fetch === 0;
  } catch (error) {
    out.error = error instanceof Error ? error.message : String(error);
    out.consoleErrors = bucket.consoleErrors.slice();
    out.pageErrors = bucket.pageErrors.slice();
    out.cspViolations = bucket.cspViolations.slice();
    out.externalRequests = bucket.externalRequests.slice();
  } finally {
    await context.close().catch(() => {});
  }
  return { out, bucket };
}

// ---------------------------------------------------------------------------
// Report assembly: summary, native-look audit, baseline comparison
// ---------------------------------------------------------------------------

function scenarioReachable(s) {
  if (!s || s.error) return false;
  if (s.view === "overflow") return Boolean(s.interaction && s.interaction.reachable);
  if (s.view === "proof" || s.view === "policy" || s.view === "stalls" || s.view === "composer") {
    return Boolean(s.interaction && s.interaction.opened);
  }
  if (s.view === "backlog") return Boolean(s.probe && s.probe.signals && s.probe.signals.backlog);
  if (s.view === "agents") return Boolean(s.probe && s.probe.signals && s.probe.signals.agents);
  return false;
}

function scenarioNote(s) {
  if (!s) return "";
  if (s.error) return `ERROR: ${s.error}`;
  const it = s.interaction;
  if (s.view === "proof" && it) return `proof via ${it.via}${it.proofToolCalled ? " (app_get_agent_proof called)" : " (no proof tool call)"}`;
  if (s.view === "policy" && it) return `policy via ${it.via}${it.direct ? " (direct route)" : ""}${s.probe && s.probe.signals && s.probe.signals.policy && s.probe.focusScope ? `; focusScope mentioned=${s.probe.focusScope.mentioned} highlighted=${s.probe.focusScope.highlighted.length > 0}` : ""}`;
  if (s.view === "stalls" && it) return `stalls via ${it.via}${it.direct ? " (direct route)" : ""}`;
  if (s.view === "composer" && it) return `composer ${it.opened ? "visible" : "not found"}${it.state && it.state.container ? `; h=${it.state.container.height}px controls=${it.state.controlCount}` : ""}`;
  if (s.view === "overflow" && it) return it.reachable ? `overflow menu open (${it.via}); items=${it.menu ? it.menu.itemCount : 0}` : `overflow menu not reachable (${it.steps ? it.steps.length : 0} attempts)`;
  if (s.view === "backlog") return s.probe && s.probe.signals.backlog ? "backlog list visible" : "backlog list not detected";
  if (s.view === "agents") return s.probe && s.probe.signals.agents ? "hierarchy visible" : "hierarchy not detected";
  return "";
}

function deriveViews(scenarios) {
  const views = {};
  for (const view of ["agents", "proof", "backlog", "policy", "stalls", "composer", "overflow"]) {
    const items = scenarios.filter((s) => s.view === view);
    const matrix = items.filter((s) => s.group === "matrix" || s.group === "overflow");
    const compact = items.filter((s) => s.group === "compact");
    const vias = Array.from(new Set(items.map((s) => s.interaction && s.interaction.via).filter(Boolean)));
    const anyDirect = items.some((s) => s.interaction && s.interaction.direct === true);
    views[view] = {
      view,
      reachable: matrix.some(scenarioReachable),
      reachableMatrix: matrix.filter(scenarioReachable).length,
      matrixScenarioCount: matrix.length,
      reachableCompact: compact.filter(scenarioReachable).length,
      compactScenarioCount: compact.length,
      directRoute: anyDirect,
      vias,
      screenshots: items.filter((s) => s.screenshot).map((s) => s.screenshot.path),
      notes: items.filter((s) => !scenarioReachable(s) || s.error).map((s) => `${s.size}/${s.theme}: ${scenarioNote(s)}`).slice(0, 4),
    };
  }
  return views;
}

function extractProbeTotals(scenarios) {
  const keys = ["fetch", "xhrOpen", "xhrSend", "webSocket", "sendBeacon", "localStorage", "sessionStorage", "indexedDB", "opfs", "caches", "clipboardWrite", "clipboardRead"];
  const totals = {};
  for (const k of keys) totals[k] = 0;
  for (const s of scenarios) {
    const p = s.appProbe;
    if (!p) continue;
    for (const k of keys) totals[k] += Number(p[k] || 0);
  }
  return totals;
}

function maxBy(scenarios, fn) {
  let best = { value: null, scenario: null };
  for (const s of scenarios) {
    const v = fn(s);
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    if (best.value === null || v > best.value) best = { value: v, scenario: s };
  }
  return best;
}

function nativeAggregate(scenarios) {
  const core = scenarios.filter((s) => s.group === "matrix" && s.audit && !s.error);
  const all = scenarios.filter((s) => s.audit && !s.error);
  const num = (s, fn) => {
    try {
      const v = fn(s);
      return typeof v === "number" && Number.isFinite(v) ? v : 0;
    } catch {
      return 0;
    }
  };
  const maxMetric = (list, fn) => maxBy(list, fn);
  const pick = (view, size, theme) => core.find((s) => s.view === view && s.size === size && s.theme === theme) || null;
  const rows = core.map((s) => {
    const a = s.audit;
    const expectedBg = THEMES[s.theme]["--color-background-primary"].toLowerCase();
    const expectedText = THEMES[s.theme]["--color-text-primary"].toLowerCase();
    return {
      view: s.view,
      size: s.size,
      theme: s.theme,
      themeAttr: a.theme.attr,
      themeApplied: a.theme.attr === s.theme && String(a.body.bg).toLowerCase() === expectedBg && String(a.theme.hostVarBg).toLowerCase() === expectedBg,
      bodyBg: a.body.bg,
      expectedBg,
      bodyColor: a.body.color,
      expectedText,
      bodyFontFamily: a.body.fontFamily,
      bodyFontSize: a.body.fontSize,
      headerHeight: a.header && a.header.present ? a.header.height : null,
      borderedCards: a.counts.borderedCards,
      borderedSurfaces: a.counts.borderedSurfaces,
      pills: a.counts.pills,
      chromaticBg: a.counts.chromaticBg,
      chromaticAreaRatio: a.chromaticAreaRatio,
      tinyTextElements: a.counts.tinyTextElements,
      buttons: a.totals.buttons,
      outlinedButtons: a.counts.outlinedButtons,
      chromaticButtons: a.counts.chromaticButtons,
      nativeSelects: a.counts.nativeSelects,
      boxShadowElements: a.counts.boxShadowElements,
      gradientElements: a.counts.gradientElements,
      iconSvgs: a.counts.iconSvgs,
      interactive: a.totals.interactive,
      fontHistogram: a.fontHistogram.slice(0, 5),
      radiusHistogram: a.radiusHistogram.slice(0, 4),
    };
  });
  const worstBordered = maxMetric(core, (s) => num(s, (x) => x.audit.counts.borderedCards));
  const worstPills = maxMetric(core, (s) => num(s, (x) => x.audit.counts.pills));
  const worstChromaticBg = maxMetric(core, (s) => num(s, (x) => x.audit.counts.chromaticBg));
  const worstChromaticArea = maxMetric(core, (s) => num(s, (x) => x.audit.chromaticAreaRatio));
  const worstTinyText = maxMetric(core, (s) => num(s, (x) => x.audit.counts.tinyTextElements));
  const worstOutlined = maxMetric(core, (s) => {
    if (!s.audit.totals.buttons) return 0;
    return s.audit.counts.outlinedButtons / s.audit.totals.buttons;
  });
  const worstChromaticButtons = maxMetric(core, (s) => num(s, (x) => x.audit.counts.chromaticButtons));
  const worstShadows = maxMetric(core, (s) => num(s, (x) => x.audit.counts.boxShadowElements));
  const worstNativeSelects = maxMetric(core, (s) => num(s, (x) => x.audit.counts.nativeSelects));
  const worstGradients = maxMetric(core, (s) => num(s, (x) => x.audit.counts.gradientElements));
  const worstHeader = maxMetric(core.filter((s) => s.audit.header && s.audit.header.present), (s) => s.audit.header.height);
  const worstInteractive = maxMetric(core, (s) => num(s, (x) => x.audit.totals.interactive));
  const themeMismatches = rows.filter((r) => !r.themeApplied).map((r) => ({ view: r.view, size: r.size, theme: r.theme, attr: r.themeAttr, bodyBg: r.bodyBg, expectedBg: r.expectedBg }));
  const ref = (view, size, theme) => {
    const r = rows.find((x) => x.view === view && x.size === size && x.theme === theme);
    return r || null;
  };
  return {
    coreScenarioCount: core.length,
    allScenarioCount: all.length,
    rows,
    refs: {
      agents380Dark: ref("agents", "380x820", "dark"),
      agents380Light: ref("agents", "380x820", "light"),
      agents1280Dark: ref("agents", "1280x800", "dark"),
      agents1280Light: ref("agents", "1280x800", "light"),
    },
    worst: {
      borderedCards: { value: worstBordered.value, scenario: worstBordered.scenario ? `${worstBordered.scenario.view} ${worstBordered.scenario.size} ${worstBordered.scenario.theme}` : null },
      pills: { value: worstPills.value, scenario: worstPills.scenario ? `${worstPills.scenario.view} ${worstPills.scenario.size} ${worstPills.scenario.theme}` : null },
      chromaticBg: { value: worstChromaticBg.value, scenario: worstChromaticBg.scenario ? `${worstChromaticBg.scenario.view} ${worstChromaticBg.scenario.size} ${worstChromaticBg.scenario.theme}` : null },
      chromaticAreaRatio: { value: worstChromaticArea.value, scenario: worstChromaticArea.scenario ? `${worstChromaticArea.scenario.view} ${worstChromaticArea.scenario.size} ${worstChromaticArea.scenario.theme}` : null },
      tinyTextElements: { value: worstTinyText.value, scenario: worstTinyText.scenario ? `${worstTinyText.scenario.view} ${worstTinyText.scenario.size} ${worstTinyText.scenario.theme}` : null },
      outlinedButtonRatio: { value: worstOutlined.value === null ? null : Number(worstOutlined.value.toFixed(3)), scenario: worstOutlined.scenario ? `${worstOutlined.scenario.view} ${worstOutlined.scenario.size} ${worstOutlined.scenario.theme}` : null },
      chromaticButtons: { value: worstChromaticButtons.value, scenario: worstChromaticButtons.scenario ? `${worstChromaticButtons.scenario.view} ${worstChromaticButtons.scenario.size} ${worstChromaticButtons.scenario.theme}` : null },
      boxShadowElements: { value: worstShadows.value, scenario: worstShadows.scenario ? `${worstShadows.scenario.view} ${worstShadows.scenario.size} ${worstShadows.scenario.theme}` : null },
      nativeSelects: { value: worstNativeSelects.value, scenario: worstNativeSelects.scenario ? `${worstNativeSelects.scenario.view} ${worstNativeSelects.scenario.size} ${worstNativeSelects.scenario.theme}` : null },
      gradientElements: { value: worstGradients.value, scenario: worstGradients.scenario ? `${worstGradients.scenario.view} ${worstGradients.scenario.size} ${worstGradients.scenario.theme}` : null },
      headerHeight: { value: worstHeader.value, scenario: worstHeader.scenario ? `${worstHeader.scenario.view} ${worstHeader.scenario.size} ${worstHeader.scenario.theme}` : null },
      interactiveControls: { value: worstInteractive.value, scenario: worstInteractive.scenario ? `${worstInteractive.scenario.view} ${worstInteractive.scenario.size} ${worstInteractive.scenario.theme}` : null },
    },
    themeMismatches,
  };
}

function buildNativeFindings(nativeAgg, scenarios) {
  const findings = [];
  const add = (severity, area, finding, evidence) => findings.push({ severity, area, finding, evidence });
  const core = scenarios.filter((s) => s.group === "matrix" && s.audit && !s.error);
  const find = (view, size, theme) => core.find((s) => s.view === view && s.size === size && s.theme === theme);
  const a = find("agents", "380x820", "dark");
  const w = nativeAgg.worst;
  const fmtSamples = (samples, n = 3) =>
    (samples || [])
      .slice(0, n)
      .map((s) => `${s.desc}${s.text ? ` ("${s.text.slice(0, 26)}")` : ""}${s.bg ? ` bg ${s.bg}` : ""}${s.size ? ` ${s.size}` : ""}`)
      .join("; ");

  if (nativeAgg.themeMismatches.length === 0) {
    add("aligned", "theming", "Host theme variables + data-theme applied correctly in every core scenario (body background matches host --color-background-primary).", "");
  } else {
    add("high", "theming", `Host theme tokens not applied in ${nativeAgg.themeMismatches.length} scenario(s).`, JSON.stringify(nativeAgg.themeMismatches.slice(0, 3)));
  }

  if (w.borderedCards.value > 0) {
    const sc = core.reduce((best, s) => (s.audit.counts.borderedCards > (best ? best.audit.counts.borderedCards : -1) ? s : best), null);
    add(
      "high",
      "surfaces",
      `Boxed card containers still used (${w.borderedCards.value} at ${w.borderedCards.scenario}). Antigravity reference uses flat borderless rows with hairline separators only.`,
      sc ? fmtSamples(sc.audit.samples.borderedCards, 4) : "",
    );
  } else {
    add("aligned", "surfaces", "No bordered card containers detected; surfaces are flat like the Antigravity reference.", "");
  }

  if (w.pills.value > 0) {
    const sc = core.reduce((best, s) => (s.audit.counts.pills > (best ? best.audit.counts.pills : -1) ? s : best), null);
    add(
      w.pills.value >= 5 ? "high" : "medium",
      "badges",
      `Pill-shaped badges/chips still present (${w.pills.value} at ${w.pills.scenario}). Reference shows plain text counts and section labels, not pills.`,
      sc ? fmtSamples(sc.audit.samples.pills, 4) : "",
    );
  } else {
    add("aligned", "badges", "No pill-shaped badges/chips detected.", "");
  }

  const chromaSc = core.reduce((best, s) => (s.audit.chromaticAreaRatio > (best ? best.audit.chromaticAreaRatio : -1) ? s : best), null);
  if (w.chromaticBg.value > 0) {
    add(
      w.chromaticAreaRatio.value >= 0.04 ? "high" : "medium",
      "color",
      `Chromatic (saturated) status surfaces still present: ${w.chromaticBg.value} elements covering ${(w.chromaticAreaRatio.value * 100).toFixed(1)}% of the viewport (${w.chromaticAreaRatio.scenario}). Reference is monochrome apart from a tiny icon accent.`,
      chromaSc ? fmtSamples(chromaSc.audit.samples.chromatic, 5) : "",
    );
  } else {
    add("aligned", "color", "No saturated surfaces detected; palette is monochrome like the reference.", "");
  }

  if (w.tinyTextElements.value > 0) {
    const sc = core.reduce((best, s) => (s.audit.counts.tinyTextElements > (best ? best.audit.counts.tinyTextElements : -1) ? s : best), null);
    add(
      w.tinyTextElements.value >= 8 ? "high" : "medium",
      "typography",
      `Dense sub-11px typography: ${w.tinyTextElements.value} text elements below 11px (${w.tinyTextElements.scenario}). Reference body/list text is ~13-14px.`,
      sc ? `font sizes: ${sc.audit.fontHistogram.map((f) => `${f.size}px x${f.count}`).join(", ")}` : "",
    );
  } else {
    add("aligned", "typography", "No text below 11px detected.", "");
  }

  const outlinedRatio = w.outlinedButtonRatio.value;
  if (outlinedRatio !== null && outlinedRatio > 0.6) {
    const sc = core.reduce((best, s) => {
      const r = s.audit.totals.buttons ? s.audit.counts.outlinedButtons / s.audit.totals.buttons : 0;
      const br = best && best.audit.totals.buttons ? best.audit.counts.outlinedButtons / best.audit.totals.buttons : -1;
      return r > br ? s : best;
    }, null);
    add(
      "medium",
      "controls",
      `Outlined-button density: ${(outlinedRatio * 100).toFixed(0)}% of buttons draw a border (${w.outlinedButtonRatio.scenario}); native surfaces favor borderless icon rows + overflow menu.`,
      sc ? `${sc.audit.counts.outlinedButtons}/${sc.audit.totals.buttons} buttons outlined; sample labels: ${sc.audit.buttonLabels.slice(0, 12).join(", ")}` : "",
    );
  }
  if (w.chromaticButtons.value > 0) {
    const sc = core.reduce((best, s) => (s.audit.counts.chromaticButtons > (best ? best.audit.counts.chromaticButtons : -1) ? s : best), null);
    add(
      "medium",
      "controls",
      `Filled accent buttons: ${w.chromaticButtons.value} chromatic button(s) (${w.chromaticButtons.scenario}); reference has no colored primary buttons.`,
      sc ? fmtSamples(sc.audit.samples.chromaticButtons.map((b) => ({ desc: b.desc, text: b.label, bg: b.bg })), 4) : "",
    );
  }
  if (w.nativeSelects.value > 0) {
    add("low", "controls", `Native <select> chrome visible (${w.nativeSelects.value} at ${w.nativeSelects.scenario}); reference uses custom menu rows/popovers.`, "");
  }
  if (w.headerHeight.value !== null && w.headerHeight.value > 72) {
    add("low", "chrome", `Header chrome is tall and dense (${w.headerHeight.value}px at ${w.headerHeight.scenario}); reference keeps a slim top row.`, "");
  }
  if (w.boxShadowElements.value > 0) {
    const sc = core.reduce((best, s) => (s.audit.counts.boxShadowElements > (best ? best.audit.counts.boxShadowElements : -1) ? s : best), null);
    add("low", "elevation", `${w.boxShadowElements.value} element(s) use box-shadow (${w.boxShadowElements.scenario}); expected only on transient popovers/drawers.`, sc ? fmtSamples(sc.audit.samples.shadows, 3) : "");
  }
  if (w.gradientElements.value > 0) {
    add("medium", "color", `Gradient fills detected (${w.gradientElements.value} at ${w.gradientElements.scenario}); reference is flat solid surfaces.`, "");
  }

  // Overflow menu
  const overflowScenarios = scenarios.filter((s) => s.view === "overflow" && !s.error);
  const reachableOverflow = overflowScenarios.filter((s) => s.interaction && s.interaction.reachable);
  if (!reachableOverflow.length) {
    add("high", "overflow-menu", "No overflow / kebab menu reachable. Secondary actions remain exposed inline instead of behind a native Antigravity-style popover menu.", overflowScenarios[0] && overflowScenarios[0].interaction && overflowScenarios[0].interaction.steps ? `visible controls tried: ${(overflowScenarios[0].interaction.steps[0].info && overflowScenarios[0].interaction.steps[0].info.visibleLabels || []).slice(0, 14).join(", ")}` : "");
  } else {
    for (const s of reachableOverflow) {
      const m = s.menu || (s.interaction && s.interaction.menu);
      if (!m) continue;
      const iconRatio = m.itemCount ? m.itemsWithIcon / m.itemCount : 0;
      const goodRadius = m.radius >= 8;
      const goodRowHeight = m.avgItemHeight >= 28 && m.avgItemHeight <= 46;
      const goodIcons = iconRatio >= 0.5;
      const issues = [];
      if (!goodRadius) issues.push(`radius ${m.radius}px (<8px)`);
      if (!goodRowHeight) issues.push(`avg row height ${m.avgItemHeight}px (expected 28-46px)`);
      if (!goodIcons) issues.push(`only ${m.itemsWithIcon}/${m.itemCount} rows have leading icons`);
      add(
        issues.length ? "medium" : "aligned",
        "overflow-menu",
        issues.length
          ? `Overflow menu reachable (${s.size} ${s.theme}) but deviates from reference popover: ${issues.join("; ")}.`
          : `Overflow menu (${s.size} ${s.theme}) matches reference popover metrics (radius ${m.radius}px, avg row ${m.avgItemHeight}px, ${m.itemsWithIcon}/${m.itemCount} rows with icons, ${m.separators} separators).`,
        `bg ${m.bg}; border ${m.border}; shadow ${m.boxShadow}; items: ${m.items.slice(0, 6).map((i) => i.label).join(" | ")}`,
      );
      break;
    }
  }

  // Composer
  const composerSc = scenarios.filter((s) => s.view === "composer" && s.group === "matrix" && !s.error);
  const c0 = composerSc.find((s) => s.size === "380x820" && s.theme === "dark") || composerSc[0];
  if (c0 && c0.composer && c0.composer.visible) {
    const c = c0.composer;
    const heavy = (c.container && c.container.height > 150) || c.controlCount >= 5;
    add(
      heavy ? "medium" : "aligned",
      "composer",
      heavy
        ? `Composer is a large always-visible multi-control dock (${c.container ? `${c.container.height}px tall, ` : ""}${c.controlCount} controls: ${c.controlLabels.slice(0, 8).join(", ")}). Native reference favors a compact input/button that expands on demand.`
        : `Composer is compact (${c.container ? `${c.container.height}px tall, ` : ""}${c.controlCount} controls).`,
      `container ${c.container ? `${c.container.desc} bg ${c.container.bg} border-top ${c.container.borderTop}` : "n/a"}; field ${c.desc} font ${c.fieldFontSize}px`,
    );
  } else {
    add("low", "composer", "Composer was not visible/found on the agents view in the 380px side pane.", "");
  }

  // Horizontal overflow
  const overflowScenes = scenarios.filter((s) => s.metrics && (s.metrics.docOverflowX === true || (s.metrics.docOverflowPx || 0) > 0 || (s.metrics.overflowingElementCount || 0) > 0));
  if (overflowScenes.length) {
    const worst = overflowScenes.slice().sort((x, y) => (y.metrics.docOverflowPx || 0) - (x.metrics.docOverflowPx || 0) || (y.metrics.overflowingElementCount || 0) - (x.metrics.overflowingElementCount || 0))[0];
    add(
      "high",
      "overflow",
      `Horizontal overflow observed in ${overflowScenes.length} scenario(s); worst ${worst.view} ${worst.size} ${worst.theme}: doc overflow ${worst.metrics.docOverflowPx}px, ${worst.metrics.overflowingElementCount} element(s) past viewport.`,
      worst.audit ? worst.audit.overflowingElements.slice(0, 3).map((e) => `${e.desc} spill ${e.spillPx}px`).join("; ") : "",
    );
  } else {
    add("aligned", "overflow", "No horizontal document overflow or elements past the viewport in any scenario (380/1280/320, dark/light).", "");
  }
  return findings;
}

function buildComparison(current, baseline) {
  if (!baseline) return null;
  const b = baseline.summary || {};
  const c = current.summary || {};
  const rows = [];
  const push = (area, label, bv, cv) => rows.push({ area, label, baseline: bv, current: cv, delta: typeof bv === "number" && typeof cv === "number" ? cv - bv : null });
  push("build", "app.html bytes", baseline.build.appHtmlBytes, current.build.appHtmlBytes);
  push("build", "app.html sha256 (short)", baseline.build.appHtmlSha256.slice(0, 12), current.build.appHtmlSha256.slice(0, 12));
  const viewKeys = ["agents", "proof", "backlog", "policy", "stalls", "composer", "overflow"];
  push("views", "views reachable (of 7)", viewKeys.filter((k) => b.viewsReachable && b.viewsReachable[k]).length, viewKeys.filter((k) => c.viewsReachable && c.viewsReachable[k]).length);
  for (const k of viewKeys) push("views", `reachable: ${k}`, Boolean(b.viewsReachable && b.viewsReachable[k]), Boolean(c.viewsReachable && c.viewsReachable[k]));
  push("routing", "direct route: review-policy", Boolean(b.directRoute && b.directRoute.policy), Boolean(c.directRoute && c.directRoute.policy));
  push("routing", "direct route: stalled", Boolean(b.directRoute && b.directRoute.stalls), Boolean(c.directRoute && c.directRoute.stalls));
  for (const k of ["agents", "backlog", "policy", "stalls", "legacy_orchestrators", "legacy_backlog"]) {
    push("routing", `route check: ${k}`, Boolean(b.routingChecks && b.routingChecks[k]), Boolean(c.routingChecks && c.routingChecks[k]));
  }
  push("security", "console errors", b.consoleErrors, c.consoleErrors);
  push("security", "page errors", b.pageErrors, c.pageErrors);
  push("security", "CSP violations", b.cspViolations, c.cspViolations);
  push("security", "external requests", b.externalRequests, c.externalRequests);
  push("security", "opaque sandbox ok", Boolean(b.opaqueOk), Boolean(c.opaqueOk));
  push("security", "theme switch ok", Boolean(b.themeSwitchOk), Boolean(c.themeSwitchOk));
  push("overflow", "max doc overflow px @380", b.maxDocOverflow && b.maxDocOverflow["380x820"] ? b.maxDocOverflow["380x820"].px : null, c.maxDocOverflow && c.maxDocOverflow["380x820"] ? c.maxDocOverflow["380x820"].px : null);
  push("overflow", "max doc overflow px @1280", b.maxDocOverflow && b.maxDocOverflow["1280x800"] ? b.maxDocOverflow["1280x800"].px : null, c.maxDocOverflow && c.maxDocOverflow["1280x800"] ? c.maxDocOverflow["1280x800"].px : null);
  push("overflow", "max doc overflow px @320", b.maxDocOverflow && b.maxDocOverflow["320x820"] ? b.maxDocOverflow["320x820"].px : null, c.maxDocOverflow && c.maxDocOverflow["320x820"] ? c.maxDocOverflow["320x820"].px : null);
  push("overflow", "max elements past viewport @380", b.maxViewportOverflowElements && b.maxViewportOverflowElements["380x820"] ? b.maxViewportOverflowElements["380x820"].count : null, c.maxViewportOverflowElements && c.maxViewportOverflowElements["380x820"] ? c.maxViewportOverflowElements["380x820"].count : null);
  push("native", "bordered card containers (max)", b.native && b.native.worst ? b.native.worst.borderedCards.value : null, c.native && c.native.worst ? c.native.worst.borderedCards.value : null);
  push("native", "pill badges/chips (max)", b.native && b.native.worst ? b.native.worst.pills.value : null, c.native && c.native.worst ? c.native.worst.pills.value : null);
  push("native", "chromatic surfaces (max count)", b.native && b.native.worst ? b.native.worst.chromaticBg.value : null, c.native && c.native.worst ? c.native.worst.chromaticBg.value : null);
  push("native", "chromatic area ratio (max)", b.native && b.native.worst ? b.native.worst.chromaticAreaRatio.value : null, c.native && c.native.worst ? c.native.worst.chromaticAreaRatio.value : null);
  push("native", "sub-11px text elements (max)", b.native && b.native.worst ? b.native.worst.tinyTextElements.value : null, c.native && c.native.worst ? c.native.worst.tinyTextElements.value : null);
  push("native", "outlined button ratio (max)", b.native && b.native.worst ? b.native.worst.outlinedButtonRatio.value : null, c.native && c.native.worst ? c.native.worst.outlinedButtonRatio.value : null);
  push("native", "filled accent buttons (max)", b.native && b.native.worst ? b.native.worst.chromaticButtons.value : null, c.native && c.native.worst ? c.native.worst.chromaticButtons.value : null);
  push("native", "native <select> controls (max)", b.native && b.native.worst ? b.native.worst.nativeSelects.value : null, c.native && c.native.worst ? c.native.worst.nativeSelects.value : null);
  push("native", "header height px (max)", b.native && b.native.worst ? b.native.worst.headerHeight.value : null, c.native && c.native.worst ? c.native.worst.headerHeight.value : null);
  push("native", "overflow menu reachable", Boolean(b.viewsReachable && b.viewsReachable.overflow), Boolean(c.viewsReachable && c.viewsReachable.overflow));
  const changes = rows.filter((r) => {
    if (r.label.includes("sha256")) return true;
    if (typeof r.baseline === "number" && typeof r.current === "number") return r.baseline !== r.current;
    return String(r.baseline) !== String(r.current);
  }).length;
  return {
    baselineBuild: { appHtmlBytes: baseline.build.appHtmlBytes, appHtmlSha256: baseline.build.appHtmlSha256, generatedAt: baseline.generatedAt, mode: baseline.mode },
    sameBuild: baseline.build.appHtmlSha256 === current.build.appHtmlSha256,
    changedRowCount: changes,
    rows,
  };
}

function buildSummary({ scenarios, aggregateBucket, routingChecks, themeSwitch, opaque, staticScanResult, views, nativeAgg, build }) {
  const metricsList = scenarios.map((s) => s.metrics).filter(Boolean);
  const sumLen = (key) => metricsList.reduce((n, m) => n + (Array.isArray(m[key]) ? m[key].length : 0), 0);
  const unknownTools = Array.from(new Set(scenarios.flatMap((s) => (s.host && s.host.unknownTools) || [])));
  const sizes = ["380x820", "1280x800", "320x820"];
  const maxDocOverflow = {};
  const maxViewportOverflowElements = {};
  for (const sz of sizes) {
    const list = scenarios.filter((s) => s.size === sz && s.audit && !s.error);
    const worstPx = maxBy(list, (s) => s.audit.doc.overflowPx);
    maxDocOverflow[sz] = { px: worstPx.value ?? 0, scenario: worstPx.scenario ? `${worstPx.scenario.view} (${worstPx.scenario.theme})` : null, scrollWidth: worstPx.scenario ? worstPx.scenario.audit.doc.scrollWidth : null, clientWidth: worstPx.scenario ? worstPx.scenario.audit.doc.clientWidth : null };
    const worstEls = maxBy(list, (s) => s.audit.overflowingElementCount);
    maxViewportOverflowElements[sz] = { count: worstEls.value ?? 0, scenario: worstEls.scenario ? `${worstEls.scenario.view} (${worstEls.scenario.theme})` : null };
  }
  const routingOk = {};
  for (const [k, v] of Object.entries(routingChecks)) routingOk[k] = Boolean(v && v.ok);
  const viewsReachable = {};
  for (const [k, v] of Object.entries(views)) viewsReachable[k] = Boolean(v.reachable);
  const directRoute = { policy: Boolean(views.policy && views.policy.directRoute), stalls: Boolean(views.stalls && views.stalls.directRoute) };
  const screenshots = scenarios.filter((s) => s.screenshot).map((s) => s.screenshot);
  const scenariosWithError = scenarios.filter((s) => s.error).map((s) => ({ view: s.view, size: s.size, theme: s.theme, error: s.error }));
  const overflowAny = sizes.some((sz) => maxDocOverflow[sz].px > 0 || maxViewportOverflowElements[sz].count > 0);
  const securityPass = sumLen("consoleErrors") === 0 && sumLen("pageErrors") === 0 && sumLen("cspViolations") === 0 && sumLen("externalRequests") === 0 && Boolean(opaque.ok) && unknownTools.length === 0;
  const routingPass = Object.values(routingOk).every(Boolean);
  return {
    securityPass,
    routingPass,
    buildStable: build.stableDuringRun !== false,
    consoleErrors: sumLen("consoleErrors"),
    pageErrors: sumLen("pageErrors"),
    cspViolations: sumLen("cspViolations"),
    externalRequests: sumLen("externalRequests"),
    consoleWarnings: metricsList.reduce((n, m) => n + (m.consoleWarnings || 0), 0),
    failedRequests: aggregateBucket.failedRequests.length,
    unknownTools,
    opaqueOk: Boolean(opaque.ok),
    themeSwitchOk: Boolean(themeSwitch.ok),
    maxDocOverflow,
    maxViewportOverflowElements,
    anyHorizontalOverflow: overflowAny,
    viewsReachable,
    directRoute,
    routingChecks: routingOk,
    scenariosWithError,
    screenshots: { count: screenshots.length, totalBytes: screenshots.reduce((n, s) => n + (s.bytes || 0), 0) },
    probeTotals: extractProbeTotals(scenarios),
    native: { worst: nativeAgg.worst, themeMismatches: nativeAgg.themeMismatches.length },
  };
}

// ---------------------------------------------------------------------------
// Markdown report rendering
// ---------------------------------------------------------------------------

function mdEsc(v) {
  return String(v == null ? "" : v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}
function mdVal(v) {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  return String(v);
}
function mdTable(headers, rows) {
  const out = [];
  out.push("| " + headers.map(mdEsc).join(" | ") + " |");
  out.push("| " + headers.map(() => "---").join(" | ") + " |");
  for (const row of rows) out.push("| " + row.map((c) => mdEsc(mdVal(c))).join(" | ") + " |");
  return out.join("\n");
}
const codeSpan = (s) => "`" + String(s) + "`";

function renderMarkdown(report) {
  const L = [];
  const s = report.summary;
  const na = report.nativeLook;
  const title = report.mode === "baseline" ? "Baseline" : "Current";
  const shotPrefix = report.mode === "baseline" ? "verification/screenshots/baseline/" : "verification/screenshots/";

  L.push("# Antigravity Plugin UI Verification — " + title + " Report");
  L.push("");
  L.push("- Generated: " + report.generatedAt + " (" + report.durationMs + " ms)");
  L.push("- Build: " + codeSpan(report.build.appHtmlPath) + " — " + report.build.appHtmlBytes + " bytes, sha256 " + codeSpan(report.build.appHtmlSha256.slice(0, 16) + "…") + ", mtime " + report.build.appHtmlMtime);
  L.push("- dist/server.mjs: " + (report.build.serverMjsBytes == null ? "n/a" : report.build.serverMjsBytes + " bytes") + "; app.html unchanged during run: " + mdVal(report.build.stableDuringRun));
  L.push("- Environment: Bun " + report.environment.bunVersion + ", " + report.environment.platform + "/" + report.environment.arch + ", " + report.environment.browserName + " " + report.environment.browserVersion + " (" + report.environment.browserChannel + "), Playwright " + report.environment.playwrightVersion + ", deterministic locale en-US / timezone UTC / reduced-motion");
  L.push("- Strict CSP under test: " + codeSpan(report.csp));
  L.push("- Mock host: SEP-1865 postMessage handshake (ui/initialize → initialized → tool-input → tool-result), aux_pane caps (message + updateModelContext) at 380/320, global caps (no message/updateModelContext) at 1280; tools/call served in-memory from deterministic mock data.");
  L.push("");

  // Verdict ---------------------------------------------------------------
  L.push("## 1. Verdict");
  L.push("");
  const check = (ok, label, detail) => L.push("- [" + (ok ? "x" : " ") + "] **" + label + "**" + (detail ? " — " + detail : ""));
  check(s.securityPass, "Strict CSP + offline isolation", "console errors " + s.consoleErrors + ", page errors " + s.pageErrors + ", CSP violations " + s.cspViolations + ", external requests " + s.externalRequests + ", unknown tools " + s.unknownTools.length + ", opaque sandbox " + (s.opaqueOk ? "ok" : "FAIL"));
  check(s.routingPass, "Entrypoint routing checks", Object.entries(s.routingChecks).map(([k, v]) => k + "=" + (v ? "pass" : "fail")).join(", "));
  check(s.themeSwitchOk, "Live host-context theme switch (dark → light)", "");
  check(!s.anyHorizontalOverflow, "No horizontal overflow", "@380 max " + s.maxDocOverflow["380x820"].px + "px / " + s.maxViewportOverflowElements["380x820"].count + " els, @1280 max " + s.maxDocOverflow["1280x800"].px + "px / " + s.maxViewportOverflowElements["1280x800"].count + " els, @320 max " + s.maxDocOverflow["320x820"].px + "px / " + s.maxViewportOverflowElements["320x820"].count + " els");
  check(s.viewsReachable.agents && s.viewsReachable.backlog, "Core views reachable", "agents=" + mdVal(s.viewsReachable.agents) + ", backlog=" + mdVal(s.viewsReachable.backlog));
  check(s.viewsReachable.proof && s.viewsReachable.policy && s.viewsReachable.stalls, "Unified Inspector views reachable", "proof=" + mdVal(s.viewsReachable.proof) + " (direct policy=" + mdVal(s.directRoute.policy) + ", direct stalled=" + mdVal(s.directRoute.stalls) + "), policy=" + mdVal(s.viewsReachable.policy) + ", stalls=" + mdVal(s.viewsReachable.stalls));
  check(s.viewsReachable.composer && s.viewsReachable.overflow, "Composer + overflow menu reachable", "composer=" + mdVal(s.viewsReachable.composer) + ", overflow=" + mdVal(s.viewsReachable.overflow));
  L.push("- Scenarios: " + report.scenarios.length + " (errors: " + s.scenariosWithError.length + "), screenshots: " + s.screenshots.count + " (" + Math.round(s.screenshots.totalBytes / 1024) + " KiB)");
  L.push("- App API probe totals across scenarios: " + Object.entries(s.probeTotals).map(([k, v]) => k + "=" + v).join(", "));
  L.push("");

  // View reachability ------------------------------------------------------
  L.push("## 2. View reachability & routing");
  L.push("");
  const viewRows = Object.values(report.views).map((v) => [
    v.view,
    v.reachableMatrix + "/" + v.matrixScenarioCount,
    v.reachableCompact + "/" + v.compactScenarioCount,
    v.directRoute,
    v.vias.join(", ") || "—",
    v.screenshots.length,
    v.notes.join("; ") || "—",
  ]);
  L.push(mdTable(["View", "Reachable (380/1280)", "Reachable (320)", "Direct route", "Via", "Shots", "Notes"], viewRows));
  L.push("");
  const routeRows = Object.entries(report.routing).map(([scene, r]) => [
    scene,
    r.expected,
    r.ok,
    (r.activeTabs || []).join(" / ") || "—",
    (r.headings || []).slice(0, 3).join(" / ") || "—",
    r.signals ? Object.entries(r.signals).filter(([, v]) => v).map(([k]) => k).join(",") || "none" : "—",
    (r.toolCalls || []).slice(0, 6).join(", ") || "—",
  ]);
  L.push(mdTable(["Routing scene", "Expected", "Pass", "Active tab(s)", "Headings", "Signals", "Tool calls"], routeRows));
  L.push("");

  // Screenshots -------------------------------------------------------------
  L.push("## 3. Screenshots (380x820 side pane, 1280x800 global, 320x820 compact; dark & light)");
  L.push("");
  const shotRows = report.scenarios.filter((sc) => sc.screenshot).map((sc) => [
    sc.screenshot.path,
    sc.view,
    sc.size,
    sc.theme,
    sc.metrics && sc.metrics.docOverflowX ? "YES (" + sc.metrics.docOverflowPx + "px)" : "no",
    sc.metrics ? sc.metrics.overflowingElementCount : "—",
    sc.metrics ? sc.metrics.consoleErrors.length + "/" + sc.metrics.pageErrors.length + "/" + sc.metrics.cspViolations.length + "/" + sc.metrics.externalRequests.length : "—",
    sc.screenshot.bytes,
    scenarioNote(sc),
  ]);
  L.push(mdTable(["File", "View", "Viewport", "Theme", "Doc overflow", "Els past viewport", "Console/Page/CSP/Ext", "Bytes", "Note"], shotRows));
  L.push("");
  if (s.scenariosWithError.length) {
    L.push("**Scenario errors:** " + s.scenariosWithError.map((e) => e.view + " " + e.size + " " + e.theme + ": " + e.error).join("; "));
    L.push("");
  }

  // Metrics -----------------------------------------------------------------
  L.push("## 4. Runtime metrics by scenario");
  L.push("");
  const metricRows = report.scenarios.map((sc) => {
    const m = sc.metrics || {};
    const a = sc.audit || {};
    const doc = a.doc || {};
    return [
      sc.group + ":" + sc.view,
      sc.size,
      sc.theme,
      sc.mode,
      (m.consoleErrors || []).length,
      (m.pageErrors || []).length,
      (m.cspViolations || []).length,
      (m.externalRequests || []).length,
      doc.scrollWidth != null ? doc.scrollWidth + "/" + doc.clientWidth : "—",
      m.docOverflowPx == null ? "—" : m.docOverflowPx,
      m.overflowingElementCount == null ? "—" : m.overflowingElementCount,
      a.fonts ? a.fonts.externalResourceCount + "/" + a.fonts.runtimeFontFaces : "—",
      sc.appProbe ? "fetch=" + sc.appProbe.fetch + " opfs=" + sc.appProbe.opfs + " ls=" + sc.appProbe.localStorage : "—",
    ];
  });
  L.push(mdTable(["Scenario", "Viewport", "Theme", "Surface", "Console err", "Page err", "CSP viol", "Ext req", "Doc scrollW/clientW", "Doc ovf px", "Els past vp", "ExtRes/FontFaces", "App probe"], metricRows));
  L.push("");
  L.push("Worst horizontal overflow: " + Object.entries(s.maxDocOverflow).map(([k, v]) => k + " → " + v.px + "px (" + (v.scenario || "n/a") + "; scrollWidth " + mdVal(v.scrollWidth) + " vs clientWidth " + mdVal(v.clientWidth) + ")").join("; ") + ".");
  L.push("");

  // Compact 320 ---------------------------------------------------------------
  L.push("## 5. Compact 320x820 overflow check");
  L.push("");
  const compact = report.scenarios.filter((sc) => sc.group === "compact" && sc.audit);
  const compactRows = compact.map((sc) => {
    const a = sc.audit;
    const worst = a.overflowingElements.slice(0, 3).map((e) => e.desc + " +" + e.spillPx + "px").join("; ");
    const clipped = a.clippedElements.slice(0, 2).map((e) => e.desc + " +" + e.spillPx + "px").join("; ");
    return [
      sc.view,
      sc.theme,
      a.doc.scrollWidth + "/" + a.doc.clientWidth,
      a.doc.overflowPx,
      a.overflowingElementCount,
      a.clippedElementCount,
      worst || "—",
      clipped || "—",
      sc.probe && sc.probe.signals ? Object.entries(sc.probe.signals).filter(([, v]) => v).map(([k]) => k).join(",") : "—",
    ];
  });
  L.push(mdTable(["View", "Theme", "Doc scrollW/clientW", "Doc overflow px", "Els past viewport", "Clipped content els", "Top overflowing elements", "Top clipped elements", "Signals"], compactRows));
  L.push("");

  // Opaque + storage + static scan ---------------------------------------------
  L.push("## 6. Opaque sandbox, storage, fonts & external URLs");
  L.push("");
  const op = report.opaque;
  L.push("- Opaque sandbox iframe (`sandbox=\"allow-scripts\"`, origin " + codeSpan(mdVal(op.origin)) + "): **" + (op.ok ? "PASS" : "FAIL") + "** — rendered=" + mdVal(op.rendered) + ", console errors=" + (op.consoleErrors || []).length + ", page errors=" + (op.pageErrors || []).length + ", CSP violations=" + (op.cspViolations || []).length + ", external requests=" + (op.externalRequests || []).length + (op.error ? ", error: " + op.error : ""));
  if (op.storageProbe) {
    L.push("- Opaque storage probe: origin=" + mdVal(op.storageProbe.origin) + ", localStorage accessible=" + mdVal(op.storageProbe.localStorageAccessible) + (op.storageProbe.localStorageError ? " (" + op.storageProbe.localStorageError + ")" : "") + ", OPFS API present=" + mdVal(op.storageProbe.opfsAvailable) + " (app must not depend on it; opfs calls=" + (op.appProbe ? op.appProbe.opfs : "n/a") + ")");
  }
  if (op.appProbe) L.push("- Opaque app probes: " + ["fetch", "xhrOpen", "webSocket", "localStorage", "sessionStorage", "indexedDB", "opfs", "caches"].map((k) => k + "=" + (op.appProbe[k] || 0)).join(", "));
  L.push("");
  const st = report.staticScan;
  const scanRows = [
    ["External resource references (markup src/href + CSS url()/@import + Google Fonts)", st.externalResourceUrlCount, "must be 0"],
    ["Custom webfont sources (@font-face " + st.fontFaceRules + ", @import " + st.cssImports + ", Google Fonts " + st.googleFontsRefs + ")", st.customFontSourceCount, "0 expected offline"],
    ["Inert http(s) string literals in JS bundle", st.externalUrlStringLiterals, "origins: " + st.externalUrlOriginsInSource.join(", ")],
    ["Markup <link> / <script src> / <img> / inline script / style", st.linkTags + " / " + st.scriptSrcAttrs + " / " + st.imgTags + " / " + st.inlineScripts + " / " + st.inlineStyles, "single-file HTML (" + st.markupBytesStripped + " B markup + " + st.styleBlockBytes + " B CSS + " + st.scriptBlockBytes + " B JS)"],
    ["CSS url() functions (data: URLs)", st.cssUrlFunctions + " (" + st.cssDataUrls + ")", "no external URL loads"],
    ["Script-block fetch()/XHR/WebSocket/sendBeacon/EventSource mentions", st.staticFetchCalls + "/" + st.staticXhrMentions + "/" + st.staticWebSocketMentions + "/" + st.staticSendBeaconMentions + "/" + st.staticEventSourceMentions, "static audit of inline bundle"],
  ];
  L.push(mdTable(["Static scan (dist/app.html)", "Value", "Note"], scanRows));
  L.push("");
  L.push("- Runtime resources across scenarios: 0 external network requests (see metrics); document.fonts runtime faces=" + (report.scenarios.find((x) => x.audit && x.audit.fonts) ? report.scenarios.find((x) => x.audit && x.audit.fonts).audit.fonts.runtimeFontFaces : 0) + " (system fonts only; body font stack: " + codeSpan(report.nativeLook.aggregate.refs.agents380Dark ? report.nativeLook.aggregate.refs.agents380Dark.bodyFontFamily : "n/a") + ").");
  L.push("");

  // Native look audit -----------------------------------------------------------
  L.push("## 7. Native look audit vs Antigravity references");
  L.push("");
  L.push("### 7.1 Reference cues (from the two Antigravity screenshots)");
  L.push("");
  for (const ref of report.references) {
    L.push("**" + ref.id + "** (" + (ref.present ? "present" : "missing") + ": " + codeSpan(ref.path) + ")");
    for (const cue of ref.cues) L.push("- " + cue);
    L.push("");
  }
  L.push("### 7.2 Computed-style snapshot (core matrix)");
  L.push("");
  const aggRows = na.aggregate.rows.map((r) => [
    r.view + " " + r.size + " " + r.theme,
    r.themeApplied,
    r.bodyBg + " / " + r.bodyColor,
    r.bodyFontSize + "px",
    r.headerHeight == null ? "—" : r.headerHeight + "px",
    r.borderedCards,
    r.pills,
    r.chromaticBg + " (" + (r.chromaticAreaRatio * 100).toFixed(1) + "%)",
    r.tinyTextElements,
    r.outlinedButtons + "/" + r.buttons,
    r.chromaticButtons,
    r.nativeSelects,
    r.boxShadowElements,
    r.interactive,
  ]);
  L.push(mdTable(["Scenario", "Theme applied", "Body bg / text", "Body font", "Header", "Bordered cards", "Pills", "Chromatic bg (area)", "Text <11px", "Outlined buttons", "Accent buttons", "Native selects", "Shadows", "Interactive"], aggRows));
  L.push("");
  const a380 = na.aggregate.refs.agents380Dark;
  const a380l = na.aggregate.refs.agents380Light;
  const sc380 = report.scenarios.find((x) => x.group === "matrix" && x.view === "agents" && x.size === "380x820" && x.theme === "dark" && x.audit);
  const sc1280 = report.scenarios.find((x) => x.group === "matrix" && x.view === "agents" && x.size === "1280x800" && x.theme === "dark" && x.audit);
  if (a380) {
    L.push("Agents 380x820 dark computed details:");
    L.push("- Font sizes: " + a380.fontHistogram.map((f) => f.size + "px ×" + f.count).join(", "));
    L.push("- Radii: " + a380.radiusHistogram.map((f) => f.radius + " ×" + f.count).join(", "));
    L.push("- Body background " + codeSpan(a380.bodyBg) + " vs host " + codeSpan(a380.expectedBg) + "; body text " + codeSpan(a380.bodyColor) + " vs host " + codeSpan(a380.expectedText) + ".");
    if (a380l) L.push("- Light theme body background " + codeSpan(a380l.bodyBg) + " vs host " + codeSpan(a380l.expectedBg) + " (theme applied=" + mdVal(a380l.themeApplied) + ").");
    L.push("- Worst across core scenarios: bordered cards " + mdVal(na.aggregate.worst.borderedCards.value) + " (" + mdVal(na.aggregate.worst.borderedCards.scenario) + "), pills " + mdVal(na.aggregate.worst.pills.value) + ", chromatic surfaces " + mdVal(na.aggregate.worst.chromaticBg.value) + " (" + ((na.aggregate.worst.chromaticAreaRatio.value || 0) * 100).toFixed(1) + "% of viewport), sub-11px text " + mdVal(na.aggregate.worst.tinyTextElements.value) + ", outlined button ratio " + mdVal(na.aggregate.worst.outlinedButtonRatio.value) + ", header " + mdVal(na.aggregate.worst.headerHeight.value) + "px, interactive controls " + mdVal(na.aggregate.worst.interactiveControls.value) + ".");
    L.push("");
    if (sc380 && sc380.audit.samples.chromatic.length) {
      L.push("Chromatic surfaces sampled (agents 380 dark): " + sc380.audit.samples.chromatic.slice(0, 8).map((c) => codeSpan(c.desc) + " " + c.bg + " " + c.size).join(", "));
      L.push("");
    }
    if (sc380 && sc380.audit.samples.borderedCards.length) {
      L.push("Bordered card samples (agents 380 dark): " + sc380.audit.samples.borderedCards.slice(0, 6).map((c) => codeSpan(c.desc) + " " + c.size).join(", "));
      L.push("");
    }
    if (sc1280 && sc1280.audit.buttonLabels.length) {
      L.push("Visible button labels (agents 1280 dark): " + sc1280.audit.buttonLabels.slice(0, 24).map((t) => codeSpan(t)).join(", "));
      L.push("");
    }
  }
  L.push("### 7.3 Findings — what still looks non-native (computed evidence)");
  L.push("");
  const sevLabel = { high: "HIGH", medium: "MEDIUM", low: "LOW", aligned: "ALIGNED" };
  for (const f of na.findings) {
    L.push("- **[" + sevLabel[f.severity] + " · " + f.area + "]** " + f.finding + (f.evidence ? " — " + f.evidence : ""));
  }
  L.push("");

  // Overflow & composer ---------------------------------------------------------
  L.push("## 8. Overflow menu & composer measurements");
  L.push("");
  const ovSc = report.scenarios.filter((x) => x.view === "overflow");
  for (const sc of ovSc) {
    if (sc.interaction && sc.interaction.reachable) {
      const m = sc.interaction.menu || sc.menu;
      L.push("- Overflow " + sc.size + " " + sc.theme + ": **open** (via " + sc.interaction.via + ")" + (m ? " — " + codeSpan(m.desc) + ", rect " + m.rect.w + "×" + m.rect.h + ", bg " + m.bg + ", radius " + m.radius + "px, border " + m.border + ", shadow " + m.boxShadow + ", avg row " + m.avgItemHeight + "px, items " + m.itemCount + " (" + m.itemsWithIcon + " with icons, " + m.itemsWithChevron + " with chevrons), separators " + m.separators + ", item fonts " + m.itemFontSizes.join("/") + "px; labels: " + m.items.slice(0, 10).map((i) => i.label).join(" | ") : "") + (sc.screenshot ? "; shot " + codeSpan(sc.screenshot.path) : ""));
    } else {
      const tried = sc.interaction && sc.interaction.steps ? sc.interaction.steps.map((st) => st.action + (st.info && st.info.found ? "(" + st.info.text + ")" : "(-)")).join(" → ") : "n/a";
      L.push("- Overflow " + sc.size + " " + sc.theme + ": **not reachable** — attempts: " + tried + "; no screenshot emitted.");
    }
  }
  const compSc = report.scenarios.filter((x) => x.view === "composer" && x.group === "matrix");
  for (const sc of compSc) {
    const c = sc.composer || (sc.interaction && sc.interaction.state);
    if (c && c.visible) {
      L.push("- Composer " + sc.size + " " + sc.theme + ": visible, field " + codeSpan(c.desc) + " (font " + c.fieldFontSize + "px, height " + c.fieldHeight + "px), container " + (c.container ? codeSpan(c.container.desc) + " height " + c.container.height + "px, bg " + c.container.bg + ", border-top " + c.container.borderTop : "n/a") + ", controls " + c.controlCount + " [" + c.controlLabels.slice(0, 10).join(", ") + "]" + (sc.interaction && sc.interaction.steps && sc.interaction.steps.length ? "; steps: " + sc.interaction.steps.map((x) => x.action + (x.clicked === false ? "(miss)" : "")).join(" → ") : "") + (sc.screenshot ? "; shot " + codeSpan(sc.screenshot.path) : ""));
    } else {
      L.push("- Composer " + sc.size + " " + sc.theme + ": **not found**" + (sc.interaction && sc.interaction.steps ? " — steps: " + sc.interaction.steps.map((x) => x.action + "(" + (x.clicked ? "clicked" : "miss") + ")").join(" → ") : ""));
    }
  }
  L.push("");

  // Before/after -----------------------------------------------------------------
  if (report.comparison) {
    L.push("## 9. Before / after vs baseline");
    L.push("");
    const cmp = report.comparison;
    L.push("- Baseline build: " + cmp.baselineBuild.appHtmlBytes + " bytes, sha256 " + codeSpan(cmp.baselineBuild.appHtmlSha256.slice(0, 16) + "…") + " (" + cmp.baselineBuild.generatedAt + ")");
    L.push("- Current build: " + report.build.appHtmlBytes + " bytes, sha256 " + codeSpan(report.build.appHtmlSha256.slice(0, 16) + "…") + (cmp.sameBuild ? " — **same build as baseline**" : "") + "; changed metrics: " + cmp.changedRowCount + "/" + cmp.rows.length);
    L.push("");
    const cmpRows = cmp.rows.filter((r) => !r.label.includes("sha256")).map((r) => [r.area, r.label, r.baseline, r.current, r.delta]);
    L.push(mdTable(["Area", "Metric", "Baseline", "Current", "Δ"], cmpRows));
    L.push("");
  } else if (report.mode !== "baseline") {
    L.push("## 9. Before / after vs baseline");
    L.push("");
    L.push("No `verification/report-baseline.json` found; run `bun verification/verify-ui.mjs --baseline` to capture a baseline for comparison.");
    L.push("");
  }

  // Artifacts --------------------------------------------------------------------
  L.push("## " + (report.comparison || report.mode !== "baseline" ? "10" : "9") + ". Artifacts & rerun");
  L.push("");
  L.push("- Screenshots: " + shotPrefix + "*.png (" + s.screenshots.count + " files, " + Math.round(s.screenshots.totalBytes / 1024) + " KiB)");
  L.push("- Machine-readable report: " + codeSpan(report.mode === "baseline" ? "verification/report-baseline.json" : "verification/report.json") + (report.mode === "baseline" ? " (plus copy at verification/report.json)" : ""));
  L.push("- Rerun: " + codeSpan("bun verification/verify-ui.mjs") + "; baseline snapshot: " + codeSpan("bun verification/verify-ui.mjs --baseline"));
  L.push("- No Antigravity host or network needed: the harness serves dist/app.html from a local 127.0.0.1 HTTP server with strict CSP and emulates the host over postMessage.");
  L.push("");
  return L.join("\n");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function getPlaywrightVersion() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE_PATH ? path.resolve(path.dirname(process.env.PLAYWRIGHT_MODULE_PATH), "package.json") : null,
    path.join(os.homedir(), "Projects", "Workflow", "studio", "node_modules", "playwright", "package.json"),
    path.join(ROOT, "node_modules", "playwright", "package.json"),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return JSON.parse(fs.readFileSync(c, "utf8")).version || "unknown";
    } catch {
      /* ignore */
    }
  }
  return "unknown";
}

async function main() {
  const startedAt = Date.now();
  if (!fs.existsSync(APP_HTML_PATH)) throw new Error("dist/app.html not found at " + APP_HTML_PATH);
  const appBytes = fs.readFileSync(APP_HTML_PATH);
  const appHtml = appBytes.toString("utf8");
  const appStat = fs.statSync(APP_HTML_PATH);
  const serverStat = fs.existsSync(SERVER_MJS_PATH) ? fs.statSync(SERVER_MJS_PATH) : null;
  const build = {
    appHtmlPath: "dist/app.html",
    appHtmlBytes: appBytes.length,
    appHtmlSha256: sha256(appBytes),
    appHtmlMtime: appStat.mtime.toISOString(),
    serverMjsBytes: serverStat ? serverStat.size : null,
    serverMjsSha256: serverStat ? sha256(fs.readFileSync(SERVER_MJS_PATH)) : null,
    stableDuringRun: null,
  };
  const scan = staticScan(appHtml);

  // Prepare screenshot directory (never delete baseline shots in normal mode)
  if (ONLY_FILTERS.length) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
  } else if (BASELINE_MODE) {
    fs.rmSync(SHOTS_DIR, { recursive: true, force: true });
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
  } else {
    fs.mkdirSync(SHOTS_ROOT, { recursive: true });
    for (const f of fs.readdirSync(SHOTS_ROOT)) {
      if (f.toLowerCase().endsWith(".png")) fs.rmSync(path.join(SHOTS_ROOT, f), { force: true });
    }
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
  }

  const hostCache = new Map();
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/app.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": STRICT_CSP,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        });
        res.end(appBytes);
        return;
      }
      if (url.pathname === "/opaque") {
        if (!hostCache.has("opaque")) {
          hostCache.set("opaque", buildHostHtml({ mode: "aux_pane", theme: "dark", scene: "agents", sandbox: "opaque" }));
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(hostCache.get("opaque"));
        return;
      }
      if (url.pathname === "/host") {
        const mode = url.searchParams.get("mode") === "global" ? "global" : "aux_pane";
        const theme = url.searchParams.get("theme") === "light" ? "light" : "dark";
        const sceneParam = url.searchParams.get("scene");
        const scene = sceneParam && SCENES[sceneParam] ? sceneParam : "agents";
        const key = `${mode}|${theme}|${scene}`;
        if (!hostCache.has(key)) hostCache.set(key, buildHostHtml({ mode, theme, scene, sandbox: "same-origin" }));
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(hostCache.get(key));
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
    } catch (error) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("host error: " + String(error));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const { chromium } = await loadPlaywright();
  const browserInfo = { channel: "unknown", version: "unknown" };
  let browser = null;
  const aggregateBucket = newBucket();
  const scenarios = [];
  const routingChecks = {};
  let themeSwitch = { ok: false, error: "not run" };
  let opaque = { ok: false, error: "not run", consoleErrors: [], pageErrors: [], cspViolations: [], externalRequests: [] };

  try {
    try {
      browser = await chromium.launch({ channel: "chrome", headless: true });
      browserInfo.channel = "chrome";
    } catch {
      browser = await chromium.launch({ headless: true });
      browserInfo.channel = "bundled-chromium";
    }
    browserInfo.version = browser.version();

    const fullList = buildScenarioList();
    const checksOnly = ONLY_FILTERS.includes("checks");
    const list = checksOnly
      ? []
      : ONLY_FILTERS.length
        ? fullList.filter((sc) => ONLY_FILTERS.some((f) => `${sc.group}/${sc.view}/${sc.size.name}/${sc.theme}/${sc.mode}/${sc.scene}`.includes(f)))
        : fullList;
    console.log(`verify-ui: ${list.length} scenarios, mode=${BASELINE_MODE ? "baseline" : "current"}, shots=${path.relative(ROOT, SHOTS_DIR)}`);
    let index = 0;
    for (const sc of list) {
      index++;
      const label = `[${String(index).padStart(2, "0")}/${list.length}] ${sc.group}/${sc.view} ${sc.size.name} ${sc.theme}`;
      process.stdout.write(label + " ... ");
      const { result, bucket } = await runScenario(browser, baseUrl, sc);
      mergeBucket(aggregateBucket, bucket);
      scenarios.push(result);
      const reachable = scenarioReachable(result);
      console.log(
        (reachable ? "reachable" : "not-reachable") +
          (result.screenshot ? " [shot " + Math.round(result.screenshot.bytes / 1024) + " KiB]" : "") +
          (result.error ? " [error: " + result.error.slice(0, 80) + "]" : ""),
      );
    }

    if (ONLY_FILTERS.length && !checksOnly) {
      // Debug mode: print scenario diagnostics and exit without overwriting reports.
      for (const r of scenarios) {
        console.log(
          JSON.stringify(
            {
              view: r.view,
              size: r.size,
              theme: r.theme,
              mode: r.mode,
              error: r.error,
              reachable: scenarioReachable(r),
              signals: r.probe && r.probe.signals,
              activeTabs: r.probe && r.probe.activeTabs,
              headings: r.probe && r.probe.headings,
              dialogCount: r.probe && r.probe.dialogCount,
              textSnippet: r.probe && r.probe.textSnippet,
              interaction: r.interaction
                ? {
                    opened: r.interaction.opened,
                    reachable: r.interaction.reachable,
                    via: r.interaction.via,
                    direct: r.interaction.direct,
                    proofToolCalled: r.interaction.proofToolCalled,
                    steps: r.interaction.steps && r.interaction.steps.map((st) => ({
                      action: st.action || st.phase,
                      clicked: st.clicked,
                      found: st.info && st.info.found,
                      text: st.info && st.info.text,
                      visibleLabels: st.info && st.info.visibleLabels,
                    })),
                    menu: r.interaction.menu || r.menu,
                    state: r.interaction.state || undefined,
                  }
                : null,
              composer: r.composer,
              metrics: r.metrics && {
                consoleErrors: r.metrics.consoleErrors,
                pageErrors: r.metrics.pageErrors,
                cspViolations: r.metrics.cspViolations,
                externalRequests: r.metrics.externalRequests,
                docOverflowPx: r.metrics.docOverflowPx,
                overflowingElementCount: r.metrics.overflowingElementCount,
              },
              audit: r.audit && {
                counts: r.audit.counts,
                doc: r.audit.doc,
                body: r.audit.body,
                theme: r.audit.theme,
                fontHistogram: r.audit.fontHistogram,
                overflowingElements: r.audit.overflowingElements.slice(0, 4),
              },
            },
            null,
            2,
          ),
        );
      }
      return;
    }

    const routingDefs = [
      ["agents", "agents"],
      ["backlog", "backlog"],
      ["policy", "policy"],
      ["stalls", "stalls"],
      ["legacy_orchestrators", "agents"],
      ["legacy_backlog", "backlog"],
    ];
    for (const [sceneName, expected] of routingDefs) {
      process.stdout.write(`[routing] ${sceneName} -> ${expected} ... `);
      const { out, bucket } = await runRoutingCheck(browser, baseUrl, sceneName, expected);
      mergeBucket(aggregateBucket, bucket);
      routingChecks[sceneName] = out;
      console.log(out.ok ? "pass" : "FAIL" + (out.error ? " (" + out.error + ")" : ""));
    }

    process.stdout.write("[theme-switch] dark -> light ... ");
    {
      const { out, bucket } = await runThemeSwitchCheck(browser, baseUrl);
      mergeBucket(aggregateBucket, bucket);
      themeSwitch = { ...out, consoleErrors: bucket.consoleErrors.slice(), pageErrors: bucket.pageErrors.slice(), cspViolations: bucket.cspViolations.slice() };
      console.log(out.ok ? "pass" : "FAIL" + (out.error ? " (" + out.error + ")" : ""));
    }

    process.stdout.write("[opaque-sandbox] sandbox=allow-scripts ... ");
    {
      const { out, bucket } = await runOpaqueCheck(browser, baseUrl);
      mergeBucket(aggregateBucket, bucket);
      opaque = out;
      console.log(out.ok ? "pass" : "FAIL" + (out.error ? " (" + out.error + ")" : ""));
    }

    if (checksOnly) {
      console.log(JSON.stringify({ routingChecks, themeSwitch, opaque }, null, 2));
      return;
    }

    const endBytes = fs.readFileSync(APP_HTML_PATH);
    build.stableDuringRun = sha256(endBytes) === build.appHtmlSha256;
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }

  const views = deriveViews(scenarios);
  const nativeAgg = nativeAggregate(scenarios);
  const findings = buildNativeFindings(nativeAgg, scenarios);
  const summary = buildSummary({
    scenarios,
    aggregateBucket,
    routingChecks,
    themeSwitch,
    opaque,
    staticScanResult: scan,
    views,
    nativeAgg,
    build,
  });
  const references = REF_IMAGES.map((r) => ({ id: r.id, path: r.path, present: fs.existsSync(r.path), cues: r.cues }));
  let comparison = null;
  if (!BASELINE_MODE) {
    const baselinePath = path.join(HERE, "report-baseline.json");
    if (fs.existsSync(baselinePath)) {
      try {
        const baselineReport = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
        comparison = buildComparison(
          { build, summary },
          baselineReport,
        );
      } catch {
        comparison = null;
      }
    }
  }

  const durationMs = Date.now() - startedAt;
  const report = {
    schema: "gobp-ui-verification/v1",
    mode: BASELINE_MODE ? "baseline" : "current",
    generatedAt: new Date().toISOString(),
    durationMs,
    build,
    environment: {
      bunVersion: typeof Bun !== "undefined" ? Bun.version : "unknown",
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      browserName: "Chromium",
      browserChannel: browserInfo.channel,
      browserVersion: browserInfo.version,
      playwrightVersion: getPlaywrightVersion(),
      locale: "en-US",
      timezoneId: "UTC",
      viewports: { sidePane: "380x820", global: "1280x800", compact: "320x820" },
      themes: ["dark", "light"],
    },
    csp: STRICT_CSP,
    references,
    staticScan: scan,
    summary,
    views,
    routing: routingChecks,
    themeSwitch,
    opaque,
    nativeLook: {
      references,
      aggregate: nativeAgg,
      findings,
    },
    scenarios,
    comparison,
  };

  const jsonText = JSON.stringify(report, null, 2);
  const mdText = renderMarkdown(report);
  fs.writeFileSync(REPORT_JSON_PATH, jsonText, "utf8");
  fs.writeFileSync(REPORT_MD_PATH, mdText, "utf8");
  if (BASELINE_MODE) {
    // Keep the canonical report.* artifacts populated with the baseline snapshot as well.
    fs.writeFileSync(path.join(HERE, "report.json"), jsonText, "utf8");
    fs.writeFileSync(path.join(HERE, "report.md"), mdText, "utf8");
  }

  // Concise stdout summary
  const reachableCount = Object.values(summary.viewsReachable).filter(Boolean).length;
  console.log("");
  console.log(`verify-ui: done in ${durationMs} ms (mode=${report.mode})`);
  console.log(`  build: dist/app.html ${build.appHtmlBytes} bytes sha256 ${build.appHtmlSha256.slice(0, 12)}… stableDuringRun=${build.stableDuringRun}`);
  console.log(`  security: consoleErrors=${summary.consoleErrors} pageErrors=${summary.pageErrors} cspViolations=${summary.cspViolations} externalRequests=${summary.externalRequests} unknownTools=${summary.unknownTools.length} opaque=${summary.opaqueOk ? "ok" : "FAIL"} themeSwitch=${summary.themeSwitchOk ? "ok" : "FAIL"}`);
  console.log(`  views reachable (${reachableCount}/7): ${Object.entries(summary.viewsReachable).map(([k, v]) => k + "=" + (v ? "yes" : "no")).join(" ")}`);
  console.log(`  direct routes: policy=${summary.directRoute.policy} stalls=${summary.directRoute.stalls}; routing checks: ${Object.entries(summary.routingChecks).map(([k, v]) => k + "=" + (v ? "pass" : "fail")).join(" ")}`);
  console.log(`  overflow: @380 ${summary.maxDocOverflow["380x820"].px}px/${summary.maxViewportOverflowElements["380x820"].count} els, @1280 ${summary.maxDocOverflow["1280x800"].px}px/${summary.maxViewportOverflowElements["1280x800"].count} els, @320 ${summary.maxDocOverflow["320x820"].px}px/${summary.maxViewportOverflowElements["320x820"].count} els`);
  console.log(`  screenshots: ${summary.screenshots.count} files (${Math.round(summary.screenshots.totalBytes / 1024)} KiB) -> ${path.relative(ROOT, SHOTS_DIR)}`);
  console.log(`  native worst: borderedCards=${summary.native.worst.borderedCards.value} pills=${summary.native.worst.pills.value} chromaticBg=${summary.native.worst.chromaticBg.value} (${((summary.native.worst.chromaticAreaRatio.value || 0) * 100).toFixed(1)}%) tinyText=${summary.native.worst.tinyTextElements.value}`);
  console.log(`  reports: ${path.relative(ROOT, REPORT_MD_PATH)}, ${path.relative(ROOT, REPORT_JSON_PATH)}${comparison ? "; comparison rows=" + comparison.rows.length + " changed=" + comparison.changedRowCount : ""}`);
}

main().catch((error) => {
  console.error("verify-ui failed:", error);
  process.exit(1);
});






