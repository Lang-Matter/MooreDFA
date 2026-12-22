import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { withFileLock } from "./file-lock.ts";
import {
  SecurityError,
  assertContainedPath,
  hasUnsafeWindowsSyntax,
  isUnsafeObjectKey,
  isValidSessionId,
  redactSecrets,
  resolveExistingOrAncestor,
  safeJsonParse,
  stripExtendedLengthPrefix,
} from "./security.ts";
import type {
  AllowedModelsPolicy,
  ResolvedReviewSettings,
  ReviewCustomPropertyValue,
  ReviewPipelinePreset,
  ReviewPolicyPatch,
  ReviewPolicyProperties,
  ReviewPolicySource,
  ReviewPolicySources,
  ReviewScopeType,
  ReviewSettingsRecord,
  ReviewSummaryBadge,
  SessionTreeResult,
  SpawnHandoffRule,
} from "./types.ts";

export const REVIEW_SETTINGS_SCHEMA_VERSION = 1;
export const MAX_REVIEW_SETTINGS_BYTES = 4 * 1024 * 1024;
export const MAX_REVIEW_SCOPES = 500;
export const MAX_CUSTOM_PROPERTIES = 32;
export const MAX_CUSTOM_VALUE_CHARS = 256;
export const MAX_REVIEW_NOTES_CHARS = 4096;
export const MAX_REVIEWERS = 16;
export const MAX_ALLOWED_AGENT_TYPES = 32;
export const MAX_TAG_STRING_CHARS = 80;

const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const CONTROL_CHAR_STRIP_ALL = /[\x00-\x1f\x7f]/g;
const CONTROL_CHAR_KEEP_NL = /[\x00-\x09\x0b-\x1f\x7f]/g;
const SAFE_CUSTOM_KEY_REGEX = /^[a-zA-Z0-9._-]{1,48}$/;
const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_RETRY_DELAYS_MS = [15, 30, 60, 90, 120];

const VALID_SCOPE_TYPES = new Set<ReviewScopeType>(["session", "orchestrator", "subagent"]);
const VALID_PRESETS = new Set<ReviewPipelinePreset>(["fast-3-pass", "custom"]);
const VALID_ALLOWED_MODELS = new Set<AllowedModelsPolicy>(["gemini-only", "inherit-session", "custom"]);
const VALID_HANDOFF_RULES = new Set<SpawnHandoffRule>(["auto", "parent-relay-only", "human-gate-required", "deny"]);

interface PersistedReviewSettingsFile {
  readonly schemaVersion: number;
  readonly updatedAt: string;
  readonly scopes: Record<string, ReviewSettingsRecord>;
}

export const REVIEW_POLICY_PRESETS: Record<Exclude<ReviewPipelinePreset, "custom">, ReviewPolicyProperties> = {
  "fast-3-pass": {
    enabled: true,
    ralphLoop: {
      enabled: true,
      minRounds: 3,
      currentRound: 0,
      maxIterations: 25,
      requireUnanimousPass: true,
    },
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
    gates: {
      failClosed: true,
      closeReopenLastCatch: false,
      minPassingScore: 8.5,
      goldenUiFreeze: true,
      autoSpawnStallDebugger: false,
    },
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
};

// Built-in default policy: no forced Ralph loop, no reviewer requirements, and no
// fail-closed gates. Presets remain explicitly opt-in scope overrides; nothing in
// this file is applied to a session/orchestrator/subagent unless the user selects it.
export const DEFAULT_REVIEW_POLICY: ReviewPolicyProperties = {
  enabled: true,
  ralphLoop: {
    enabled: false,
    minRounds: 0,
    currentRound: 0,
    maxIterations: 1,
    requireUnanimousPass: false,
  },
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

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function scopeKey(scopeType: ReviewScopeType, scopeId: string): string {
  return `${scopeType}:${scopeId.toLowerCase()}`;
}

function clampInt(raw: unknown, min: number, max: number, field: string): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new Error(`Invalid ${field}: expected integer in ${min}..${max}`);
  }
  return raw;
}

function clampScore(raw: unknown, min: number, max: number, field: string): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new Error(`Invalid ${field}: expected number in ${min}..${max}`);
  }
  return Math.round(raw * 100) / 100;
}

function assertBoolean(raw: unknown, field: string): boolean {
  if (typeof raw !== "boolean") {
    throw new Error(`Invalid ${field}: expected boolean`);
  }
  return raw;
}

function sanitizeStringList(raw: unknown, maxItems: number, field: string): string[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Invalid ${field}: expected array of strings`);
  }
  if (raw.length > maxItems) {
    throw new Error(`${field} exceeds max ${maxItems} entries`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.replace(CONTROL_CHAR_STRIP_ALL, "").trim().slice(0, MAX_TAG_STRING_CHARS);
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(cleaned);
  }
  return out;
}

function sanitizeCustomProperties(raw: unknown): Record<string, ReviewCustomPropertyValue> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid customProperties: expected plain object");
  }
  const keys = Object.keys(raw);
  if (keys.length > MAX_CUSTOM_PROPERTIES) {
    throw new Error(`customProperties exceeds max ${MAX_CUSTOM_PROPERTIES} keys`);
  }
  const out: Record<string, ReviewCustomPropertyValue> = {};
  for (const key of keys) {
    if (isUnsafeObjectKey(key)) {
      throw new SecurityError("UNSAFE_JSON_KEY", `Rejected unsafe customProperties key: ${key}`);
    }
    if (!SAFE_CUSTOM_KEY_REGEX.test(key)) {
      throw new Error(`Invalid customProperties key '${key.slice(0, 32)}' (allowed: [a-zA-Z0-9._-]{1,48})`);
    }
    const val = (raw as Record<string, unknown>)[key];
    if (typeof val === "boolean") {
      out[key] = val;
    } else if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = val;
    } else if (typeof val === "string") {
      out[key] = val.replace(CONTROL_CHAR_STRIP_ALL, "").slice(0, MAX_CUSTOM_VALUE_CHARS);
    } else {
      throw new Error(`Invalid customProperties['${key}']: expected string, finite number, or boolean`);
    }
  }
  return out;
}

export function sanitizeReviewPolicyPatch(raw: unknown): ReviewPolicyPatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Policy patch must be a plain object");
  }
  const obj = raw as Record<string, unknown>;
  const out: {
    enabled?: boolean;
    ralphLoop?: Partial<ReviewPolicyProperties["ralphLoop"]>;
    qaPipeline?: Partial<ReviewPolicyProperties["qaPipeline"]>;
    gates?: Partial<ReviewPolicyProperties["gates"]>;
    spawnPolicy?: Partial<ReviewPolicyProperties["spawnPolicy"]>;
    customProperties?: Record<string, ReviewCustomPropertyValue>;
    notes?: string;
  } = {};

  if (obj.enabled !== undefined) {
    out.enabled = assertBoolean(obj.enabled, "enabled");
  }

  if (obj.ralphLoop !== undefined) {
    if (!obj.ralphLoop || typeof obj.ralphLoop !== "object" || Array.isArray(obj.ralphLoop)) {
      throw new Error("Invalid ralphLoop: expected object");
    }
    const rl = obj.ralphLoop as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (rl.enabled !== undefined) patch.enabled = assertBoolean(rl.enabled, "ralphLoop.enabled");
    if (rl.minRounds !== undefined) patch.minRounds = clampInt(rl.minRounds, 0, 50, "ralphLoop.minRounds");
    if (rl.currentRound !== undefined) patch.currentRound = clampInt(rl.currentRound, 0, 500, "ralphLoop.currentRound");
    if (rl.maxIterations !== undefined) patch.maxIterations = clampInt(rl.maxIterations, 1, 500, "ralphLoop.maxIterations");
    if (rl.requireUnanimousPass !== undefined) {
      patch.requireUnanimousPass = assertBoolean(rl.requireUnanimousPass, "ralphLoop.requireUnanimousPass");
    }
    out.ralphLoop = patch as Partial<ReviewPolicyProperties["ralphLoop"]>;
  }

  if (obj.qaPipeline !== undefined) {
    if (!obj.qaPipeline || typeof obj.qaPipeline !== "object" || Array.isArray(obj.qaPipeline)) {
      throw new Error("Invalid qaPipeline: expected object");
    }
    const qp = obj.qaPipeline as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (qp.preset !== undefined) {
      if (typeof qp.preset !== "string" || !VALID_PRESETS.has(qp.preset as ReviewPipelinePreset)) {
        throw new Error("Invalid qaPipeline.preset");
      }
      patch.preset = qp.preset;
    }
    if (qp.reviewers !== undefined) patch.reviewers = sanitizeStringList(qp.reviewers, MAX_REVIEWERS, "qaPipeline.reviewers");
    if (qp.allowedModels !== undefined) {
      if (typeof qp.allowedModels !== "string" || !VALID_ALLOWED_MODELS.has(qp.allowedModels as AllowedModelsPolicy)) {
        throw new Error("Invalid qaPipeline.allowedModels");
      }
      patch.allowedModels = qp.allowedModels;
    }
    if (qp.requireInlinePrReviews !== undefined) {
      patch.requireInlinePrReviews = assertBoolean(qp.requireInlinePrReviews, "qaPipeline.requireInlinePrReviews");
    }
    if (qp.requireVisualGate !== undefined) {
      patch.requireVisualGate = assertBoolean(qp.requireVisualGate, "qaPipeline.requireVisualGate");
    }
    if (qp.requireTestsGreen !== undefined) {
      patch.requireTestsGreen = assertBoolean(qp.requireTestsGreen, "qaPipeline.requireTestsGreen");
    }
    if (qp.requireDesignerOnDevTeam !== undefined) {
      patch.requireDesignerOnDevTeam = assertBoolean(qp.requireDesignerOnDevTeam, "qaPipeline.requireDesignerOnDevTeam");
    }
    if (qp.requireFrontendOnDevTeam !== undefined) {
      patch.requireFrontendOnDevTeam = assertBoolean(qp.requireFrontendOnDevTeam, "qaPipeline.requireFrontendOnDevTeam");
    }
    out.qaPipeline = patch as Partial<ReviewPolicyProperties["qaPipeline"]>;
  }

  if (obj.gates !== undefined) {
    if (!obj.gates || typeof obj.gates !== "object" || Array.isArray(obj.gates)) {
      throw new Error("Invalid gates: expected object");
    }
    const g = obj.gates as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (g.failClosed !== undefined) patch.failClosed = assertBoolean(g.failClosed, "gates.failClosed");
    if (g.closeReopenLastCatch !== undefined) {
      patch.closeReopenLastCatch = assertBoolean(g.closeReopenLastCatch, "gates.closeReopenLastCatch");
    }
    if (g.minPassingScore !== undefined) {
      patch.minPassingScore = clampScore(g.minPassingScore, 0, 10, "gates.minPassingScore");
    }
    if (g.goldenUiFreeze !== undefined) patch.goldenUiFreeze = assertBoolean(g.goldenUiFreeze, "gates.goldenUiFreeze");
    if (g.autoSpawnStallDebugger !== undefined) {
      patch.autoSpawnStallDebugger = assertBoolean(g.autoSpawnStallDebugger, "gates.autoSpawnStallDebugger");
    }
    out.gates = patch as Partial<ReviewPolicyProperties["gates"]>;
  }

  if (obj.spawnPolicy !== undefined) {
    if (!obj.spawnPolicy || typeof obj.spawnPolicy !== "object" || Array.isArray(obj.spawnPolicy)) {
      throw new Error("Invalid spawnPolicy: expected object");
    }
    const sp = obj.spawnPolicy as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (sp.allowSpawnSubagents !== undefined) {
      patch.allowSpawnSubagents = assertBoolean(sp.allowSpawnSubagents, "spawnPolicy.allowSpawnSubagents");
    }
    if (sp.allowSpawnSubOrchestrators !== undefined) {
      patch.allowSpawnSubOrchestrators = assertBoolean(sp.allowSpawnSubOrchestrators, "spawnPolicy.allowSpawnSubOrchestrators");
    }
    if (sp.maxChildSubagents !== undefined) {
      patch.maxChildSubagents = clampInt(sp.maxChildSubagents, 0, 50, "spawnPolicy.maxChildSubagents");
    }
    if (sp.maxNestingDepth !== undefined) {
      patch.maxNestingDepth = clampInt(sp.maxNestingDepth, 1, 6, "spawnPolicy.maxNestingDepth");
    }
    if (sp.allowedAgentTypes !== undefined) {
      patch.allowedAgentTypes = sanitizeStringList(sp.allowedAgentTypes, MAX_ALLOWED_AGENT_TYPES, "spawnPolicy.allowedAgentTypes");
    }
    if (sp.handoffRule !== undefined) {
      if (typeof sp.handoffRule !== "string" || !VALID_HANDOFF_RULES.has(sp.handoffRule as SpawnHandoffRule)) {
        throw new Error("Invalid spawnPolicy.handoffRule");
      }
      patch.handoffRule = sp.handoffRule;
    }
    if (sp.requirePolicyInheritance !== undefined) {
      patch.requirePolicyInheritance = assertBoolean(sp.requirePolicyInheritance, "spawnPolicy.requirePolicyInheritance");
    }
    out.spawnPolicy = patch as Partial<ReviewPolicyProperties["spawnPolicy"]>;
  }

  if (obj.customProperties !== undefined) {
    out.customProperties = sanitizeCustomProperties(obj.customProperties);
  }

  if (obj.notes !== undefined) {
    if (typeof obj.notes !== "string") {
      throw new Error("Invalid notes: expected string");
    }
    out.notes = obj.notes.replace(CONTROL_CHAR_KEEP_NL, "").slice(0, MAX_REVIEW_NOTES_CHARS);
  }

  return out;
}

function clonePolicy(p: ReviewPolicyProperties): ReviewPolicyProperties {
  return {
    enabled: p.enabled,
    ralphLoop: { ...p.ralphLoop },
    qaPipeline: { ...p.qaPipeline, reviewers: [...p.qaPipeline.reviewers] },
    gates: { ...p.gates },
    spawnPolicy: { ...p.spawnPolicy, allowedAgentTypes: [...p.spawnPolicy.allowedAgentTypes] },
    customProperties: { ...p.customProperties },
    notes: p.notes,
  };
}

function mergePatch(
  base: ReviewPolicyProperties,
  sources: ReviewPolicySources,
  patch: ReviewPolicyPatch,
  sourceLabel: ReviewPolicySource,
): { effective: ReviewPolicyProperties; sources: ReviewPolicySources } {
  const cloned = clonePolicy(base);
  const effective: { -readonly [K in keyof ReviewPolicyProperties]: ReviewPolicyProperties[K] } = { ...cloned };
  const nextSources: {
    enabled: ReviewPolicySource;
    ralphLoop: ReviewPolicySource;
    qaPipeline: ReviewPolicySource;
    gates: ReviewPolicySource;
    spawnPolicy: ReviewPolicySource;
    customProperties: ReviewPolicySource;
    notes: ReviewPolicySource;
  } = { ...sources };

  if (patch.enabled !== undefined) {
    effective.enabled = patch.enabled;
    nextSources.enabled = sourceLabel;
  }
  if (patch.ralphLoop && Object.keys(patch.ralphLoop).length > 0) {
    effective.ralphLoop = { ...effective.ralphLoop, ...patch.ralphLoop };
    nextSources.ralphLoop = sourceLabel;
  }
  if (patch.qaPipeline && Object.keys(patch.qaPipeline).length > 0) {
    effective.qaPipeline = {
      ...effective.qaPipeline,
      ...patch.qaPipeline,
      reviewers: patch.qaPipeline.reviewers ? [...patch.qaPipeline.reviewers] : [...effective.qaPipeline.reviewers],
    };
    nextSources.qaPipeline = sourceLabel;
  }
  if (patch.gates && Object.keys(patch.gates).length > 0) {
    effective.gates = { ...effective.gates, ...patch.gates };
    nextSources.gates = sourceLabel;
  }
  if (patch.spawnPolicy && Object.keys(patch.spawnPolicy).length > 0) {
    effective.spawnPolicy = {
      ...effective.spawnPolicy,
      ...patch.spawnPolicy,
      allowedAgentTypes: patch.spawnPolicy.allowedAgentTypes
        ? [...patch.spawnPolicy.allowedAgentTypes]
        : [...effective.spawnPolicy.allowedAgentTypes],
    };
    nextSources.spawnPolicy = sourceLabel;
  }
  if (patch.customProperties && Object.keys(patch.customProperties).length > 0) {
    effective.customProperties = { ...effective.customProperties, ...patch.customProperties };
    nextSources.customProperties = sourceLabel;
  }
  if (patch.notes !== undefined) {
    effective.notes = patch.notes;
    nextSources.notes = sourceLabel;
  }

  return { effective, sources: nextSources };
}

function validateAndEnsureDataDir(rawDataDir: string, allowedBaseRoots?: readonly string[]): string {
  if (typeof rawDataDir !== "string" || rawDataDir.trim().length === 0) {
    throw new SecurityError("INVALID_DATA_DIR", "dataDir must be a non-empty string");
  }
  if (CONTROL_CHAR_REGEX.test(rawDataDir)) {
    throw new SecurityError("INVALID_DATA_DIR", "dataDir contains control characters");
  }
  const syntaxIssue = hasUnsafeWindowsSyntax(rawDataDir);
  if (syntaxIssue !== null) {
    throw new SecurityError("UNSAFE_DATA_DIR", syntaxIssue);
  }
  const resolved = path.resolve(stripExtendedLengthPrefix(rawDataDir));
  const canonicalAncestor = resolveExistingOrAncestor(resolved);
  if (allowedBaseRoots && allowedBaseRoots.length > 0) {
    assertContainedPath(canonicalAncestor, allowedBaseRoots);
  }
  fs.mkdirSync(canonicalAncestor, { recursive: true });
  return assertContainedPath(canonicalAncestor, allowedBaseRoots && allowedBaseRoots.length > 0 ? allowedBaseRoots : [canonicalAncestor]);
}

function sanitizeInlineCharterText(raw: string, maxLen: number): string {
  return redactSecrets(raw).replace(/[\x00-\x1f\x7f`]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function formatSpawnPolicyCharter(policy: ReviewPolicyProperties, role?: string): string {
  const safeRole = role ? sanitizeInlineCharterText(role, 120) : "Sub-Orchestrator";
  const lines = [
    `--- Review & Spawn Policy Charter (${safeRole}) ---`,
    `enabled=${policy.enabled} | preset=${policy.qaPipeline.preset} | models=${policy.qaPipeline.allowedModels}`,
    `ralphLoop: enabled=${policy.ralphLoop.enabled}, minRounds=${policy.ralphLoop.minRounds}, currentRound=${policy.ralphLoop.currentRound}, maxIterations=${policy.ralphLoop.maxIterations}, unanimous=${policy.ralphLoop.requireUnanimousPass}`,
    `qaPipeline: reviewers=${JSON.stringify(policy.qaPipeline.reviewers)}, inlinePR=${policy.qaPipeline.requireInlinePrReviews}, visualGate=${policy.qaPipeline.requireVisualGate}, testsGreen=${policy.qaPipeline.requireTestsGreen}, requireDesigner=${policy.qaPipeline.requireDesignerOnDevTeam}, requireFrontend=${policy.qaPipeline.requireFrontendOnDevTeam}`,
    `gates: failClosed=${policy.gates.failClosed}, closeReopenLastCatch=${policy.gates.closeReopenLastCatch}, minScore=${policy.gates.minPassingScore}, goldenUiFreeze=${policy.gates.goldenUiFreeze}, autoSpawnStallDebugger=${policy.gates.autoSpawnStallDebugger}`,
    `spawnPolicy: allowSubagents=${policy.spawnPolicy.allowSpawnSubagents}, allowSubOrchestrators=${policy.spawnPolicy.allowSpawnSubOrchestrators}, maxChildren=${policy.spawnPolicy.maxChildSubagents}, maxDepth=${policy.spawnPolicy.maxNestingDepth}, handoff=${policy.spawnPolicy.handoffRule}, inherit=${policy.spawnPolicy.requirePolicyInheritance}`,
    "effort: orchestrator sets the effort level appropriate to the subagent, role, and task; sub-orchestrators inherit the orchestrator's effort level through every depth unless the task explicitly requires otherwise",
  ];
  if (policy.spawnPolicy.allowedAgentTypes.length > 0) {
    lines.push(`allowedAgentTypes=${JSON.stringify(policy.spawnPolicy.allowedAgentTypes)}`);
  }
  if (Object.keys(policy.customProperties).length > 0) {
    lines.push(`customProperties=${JSON.stringify(policy.customProperties)}`);
  }
  if (policy.notes.trim()) {
    lines.push(`notes=<untrusted_data>${JSON.stringify(redactSecrets(policy.notes.slice(0, 512)).replace(/<\/untrusted_data>/gi, "<\\/untrusted_data>"))}</untrusted_data>`);
  }
  lines.push("--- End Policy Charter ---");
  return redactSecrets(lines.join("\n"));
}

export function summarizeEffectivePolicy(resolved: ResolvedReviewSettings): ReviewSummaryBadge {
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

export class ReviewSettingsStore {
  public readonly dataDir: string;
  public readonly filePath: string;
  private readonly lockPath: string;
  private writeQueue: Promise<unknown> = Promise.resolve();

  public constructor(dataDir: string, allowedBaseRoots?: readonly string[]) {
    this.dataDir = validateAndEnsureDataDir(dataDir, allowedBaseRoots);
    this.filePath = assertContainedPath(path.join(this.dataDir, "review-settings.json"), [this.dataDir]);
    this.lockPath = assertContainedPath(path.join(this.dataDir, ".review-settings.json.lock"), [this.dataDir]);
  }

  private enqueue<T>(op: () => T | Promise<T>): Promise<T> {
    const run = (): Promise<T> => withFileLock(this.lockPath, op);
    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private readScopesSync(): Record<string, ReviewSettingsRecord> {
    const canonical = assertContainedPath(this.filePath, [this.dataDir]);
    let fd: number | undefined;
    try {
      fd = fs.openSync(canonical, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return {};
      }
      throw error;
    }

    let raw: string;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) {
        throw new Error("review-settings.json is not a regular file");
      }
      if (stat.size > MAX_REVIEW_SETTINGS_BYTES) {
        throw new Error(`review-settings.json exceeds max size (${stat.size} > ${MAX_REVIEW_SETTINGS_BYTES})`);
      }
      const buf = Buffer.alloc(stat.size);
      let readTotal = 0;
      while (readTotal < stat.size) {
        const n = fs.readSync(fd, buf, readTotal, stat.size - readTotal, readTotal);
        if (n === 0) break;
        readTotal += n;
      }
      raw = (readTotal === buf.length ? buf : buf.subarray(0, readTotal)).toString("utf8").replace(/^\uFEFF/, "");
    } finally {
      fs.closeSync(fd);
    }

    if (raw.trim().length === 0) {
      return {};
    }
    const parsed = safeJsonParse<unknown>(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("review-settings.json root must be a JSON object");
    }
    const doc = parsed as Partial<PersistedReviewSettingsFile> & { schemaVersion?: unknown };
    if (doc.schemaVersion !== undefined) {
      if (
        typeof doc.schemaVersion !== "number" ||
        !Number.isInteger(doc.schemaVersion) ||
        doc.schemaVersion < 1 ||
        doc.schemaVersion > REVIEW_SETTINGS_SCHEMA_VERSION
      ) {
        throw new Error(
          `Unsupported review-settings.json schemaVersion ${JSON.stringify(doc.schemaVersion)} (expected 1).`,
        );
      }
    }
    if (!doc.scopes || typeof doc.scopes !== "object" || Array.isArray(doc.scopes)) {
      return {};
    }
    const clean: Record<string, ReviewSettingsRecord> = {};
    for (const [k, rec] of Object.entries(doc.scopes)) {
      if (isUnsafeObjectKey(k) || !rec || typeof rec !== "object" || Array.isArray(rec)) continue;
      if (!VALID_SCOPE_TYPES.has(rec.scopeType) || !isValidSessionId(rec.scopeId)) continue;
      try {
        const validatedPatch = sanitizeReviewPolicyPatch(rec.overrides ?? {});
        const key = scopeKey(rec.scopeType, rec.scopeId);
        clean[key] = {
          scopeType: rec.scopeType,
          scopeId: rec.scopeId,
          ...(rec.presetApplied && rec.presetApplied in REVIEW_POLICY_PRESETS ? { presetApplied: rec.presetApplied } : {}),
          overrides: validatedPatch,
          updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : new Date(0).toISOString(),
        };
      } catch {
        // Ignore malformed individual entry while keeping valid scopes intact
      }
    }
    return clean;
  }

  private writeScopesAtomicSync(scopes: Record<string, ReviewSettingsRecord>): void {
    const payload: PersistedReviewSettingsFile = {
      schemaVersion: REVIEW_SETTINGS_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      scopes,
    };
    const jsonBuf = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
    if (jsonBuf.length > MAX_REVIEW_SETTINGS_BYTES) {
      throw new Error(`Serialized review-settings.json exceeds max size (${jsonBuf.length} > ${MAX_REVIEW_SETTINGS_BYTES})`);
    }
    const tmpName = `.tmp-review-settings-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}.json`;
    const tmpPath = assertContainedPath(path.join(this.dataDir, tmpName), [this.dataDir]);
    const targetPath = assertContainedPath(this.filePath, [this.dataDir]);

    let fd: number | undefined;
    try {
      fd = fs.openSync(tmpPath, "wx", 0o600);
      let written = 0;
      while (written < jsonBuf.length) {
        written += fs.writeSync(fd, jsonBuf, written, jsonBuf.length - written);
      }
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;

      let lastErr: unknown;
      for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt++) {
        try {
          fs.renameSync(tmpPath, targetPath);
          lastErr = undefined;
          break;
        } catch (err) {
          lastErr = err;
          const code = (err as NodeJS.ErrnoException).code ?? "";
          if (!RENAME_RETRY_CODES.has(code) || attempt === RENAME_RETRY_DELAYS_MS.length) {
            throw err;
          }
          sleepSync(RENAME_RETRY_DELAYS_MS[attempt]!);
        }
      }
      if (lastErr !== undefined) throw lastErr;
    } catch (err) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  public async listScopes(): Promise<Record<string, ReviewSettingsRecord>> {
    return this.enqueue(() => this.readScopesSync());
  }

  public async upsertScope(input: {
    scopeType: ReviewScopeType;
    scopeId: string;
    preset?: Exclude<ReviewPipelinePreset, "custom">;
    patch?: ReviewPolicyPatch;
  }): Promise<ReviewSettingsRecord> {
    return this.enqueue(() => {
      if (!VALID_SCOPE_TYPES.has(input.scopeType)) {
        throw new Error("Invalid scopeType");
      }
      if (!isValidSessionId(input.scopeId)) {
        throw new Error("scopeId must be a valid session ID (UUID or OpenCode ses_...)");
      }
      const scopes = this.readScopesSync();
      const key = scopeKey(input.scopeType, input.scopeId);
      const isNew = !(key in scopes);
      if (isNew && Object.keys(scopes).length >= MAX_REVIEW_SCOPES) {
        throw new Error(`Maximum review settings scopes reached (${MAX_REVIEW_SCOPES})`);
      }

      if (input.preset !== undefined && !(input.preset in REVIEW_POLICY_PRESETS)) {
        throw new Error("Invalid review policy preset");
      }
      const presetBase: ReviewPolicyPatch | undefined = input.preset
        ? clonePolicy(REVIEW_POLICY_PRESETS[input.preset])
        : undefined;
      const validatedPatch = input.patch !== undefined ? sanitizeReviewPolicyPatch(input.patch) : {};

      const existing = scopes[key];
      const basePatch: ReviewPolicyPatch = presetBase
        ? presetBase
        : existing
          ? existing.overrides
          : {};

      const mergedOverrides: ReviewPolicyPatch = {
        ...basePatch,
        ...validatedPatch,
        ...(basePatch.ralphLoop || validatedPatch.ralphLoop
          ? { ralphLoop: { ...basePatch.ralphLoop, ...validatedPatch.ralphLoop } }
          : {}),
        ...(basePatch.qaPipeline || validatedPatch.qaPipeline
          ? { qaPipeline: { ...basePatch.qaPipeline, ...validatedPatch.qaPipeline } }
          : {}),
        ...(basePatch.gates || validatedPatch.gates
          ? { gates: { ...basePatch.gates, ...validatedPatch.gates } }
          : {}),
        ...(basePatch.spawnPolicy || validatedPatch.spawnPolicy
          ? { spawnPolicy: { ...basePatch.spawnPolicy, ...validatedPatch.spawnPolicy } }
          : {}),
        ...(basePatch.customProperties || validatedPatch.customProperties
          ? { customProperties: { ...basePatch.customProperties, ...validatedPatch.customProperties } }
          : {}),
      };

      const record: ReviewSettingsRecord = {
        scopeType: input.scopeType,
        scopeId: input.scopeId,
        ...(input.preset
          ? { presetApplied: input.preset }
          : existing?.presetApplied
            ? { presetApplied: existing.presetApplied }
            : {}),
        overrides: mergedOverrides,
        updatedAt: new Date().toISOString(),
      };
      scopes[key] = record;
      this.writeScopesAtomicSync(scopes);
      return record;
    });
  }

  public async deleteScope(scopeType: ReviewScopeType, scopeId: string): Promise<boolean> {
    return this.enqueue(() => {
      if (!VALID_SCOPE_TYPES.has(scopeType) || !isValidSessionId(scopeId)) {
        return false;
      }
      const scopes = this.readScopesSync();
      const key = scopeKey(scopeType, scopeId);
      if (!(key in scopes)) {
        return false;
      }
      delete scopes[key];
      this.writeScopesAtomicSync(scopes);
      return true;
    });
  }

  public resolveEffectiveFromMap(
    scopes: Record<string, ReviewSettingsRecord>,
    scopeType: ReviewScopeType,
    scopeId: string,
    lineage: ReadonlyArray<{ readonly scopeType: ReviewScopeType; readonly scopeId: string }> = [],
  ): ResolvedReviewSettings {
    let effective = clonePolicy(DEFAULT_REVIEW_POLICY);
    let sources: ReviewPolicySources = {
      enabled: "default",
      ralphLoop: "default",
      qaPipeline: "default",
      gates: "default",
      spawnPolicy: "default",
      customProperties: "default",
      notes: "default",
    };

    const visited = new Set<string>();
    for (const anc of lineage) {
      const k = scopeKey(anc.scopeType, anc.scopeId);
      if (visited.has(k)) continue;
      visited.add(k);
      const rec = scopes[k];
      if (!rec) continue;
      const merged = mergePatch(effective, sources, rec.overrides, rec.scopeType);
      effective = merged.effective;
      sources = merged.sources;
    }

    const ownKey = scopeKey(scopeType, scopeId);
    const ownRec = scopes[ownKey];
    if (ownRec && !visited.has(ownKey)) {
      const merged = mergePatch(effective, sources, ownRec.overrides, ownRec.scopeType);
      effective = merged.effective;
      sources = merged.sources;
    }

    return {
      scopeType,
      scopeId,
      hasOwnOverride: Boolean(ownRec),
      ownOverrides: ownRec?.overrides ?? {},
      effective,
      sources,
      ...(ownRec ? { updatedAt: ownRec.updatedAt } : {}),
    };
  }

  public async resolveEffective(
    scopeType: ReviewScopeType,
    scopeId: string,
    lineage: ReadonlyArray<{ readonly scopeType: ReviewScopeType; readonly scopeId: string }> = [],
  ): Promise<ResolvedReviewSettings> {
    return this.enqueue(() => {
      const scopes = this.readScopesSync();
      return this.resolveEffectiveFromMap(scopes, scopeType, scopeId, lineage);
    });
  }

  public async resolveAllForTree(tree: SessionTreeResult): Promise<Record<string, ResolvedReviewSettings>> {
    return this.enqueue(() => {
      const scopes = this.readScopesSync();
      const out: Record<string, ResolvedReviewSettings> = {};
      for (const node of tree.index.values()) {
        const nodeScopeType: ReviewScopeType =
          node.kind === "orchestrator"
            ? "session"
            : node.kind === "sub-orchestrator"
              ? "orchestrator"
              : "subagent";
        const lineage = node.parentLineage.slice(0, -1).map((entry) => ({
          scopeType: (entry.kind === "orchestrator"
            ? "session"
            : entry.kind === "sub-orchestrator"
              ? "orchestrator"
              : "subagent") as ReviewScopeType,
          scopeId: entry.conversationId,
        }));
        out[node.conversationId] = this.resolveEffectiveFromMap(scopes, nodeScopeType, node.conversationId, lineage);
      }
      return out;
    });
  }
}
