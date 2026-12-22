import type { HarnessKind } from "../../core-model/src/core-objects.ts";

export type { HarnessKind };

export type AgentStatus = "active" | "killed" | "unknown";

export type LiveStatus = "running" | "idle" | "killed";

export type StatusSource = "transcript-mtime" | "kill-proof" | "missing" | "opencode-db";

export type SessionSource = "antigravity" | "opencode" | "auto";

export type ServerSurface = "antigravity" | "opencode";

export type AgentNodeKind = "orchestrator" | "sub-orchestrator" | "subagent";

export type OmaRegistryStatus =
  | "oma-registered"
  | "workspace-registered"
  | "plugin-registered"
  | "custom-defined"
  | "unregistered";

export type OmaAgentSource = "oma-host" | "workspace" | "workspace-plugin";

export interface OmaAgentEntry {
  readonly name: string;
  readonly description: string;
  readonly source: OmaAgentSource;
  readonly filePath: string;
  readonly fileUri: string;
  readonly sha256FileHash: string;
}

export interface OmaAgentTypeProof {
  readonly typeName: string;
  readonly status: OmaRegistryStatus;
  readonly definitionPath?: string;
  readonly definitionUri?: string;
  readonly description?: string;
  readonly definitionHash?: string;
  readonly definedAtLine?: number;
  readonly definedInTranscriptPath?: string;
  readonly definedInTranscriptUri?: string;
}

export interface TranscriptProofRef {
  readonly transcriptPath: string;
  readonly transcriptUri: string;
  readonly lineNumber: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly sha256ExcerptHash: string;
  readonly rawExcerptRedacted: string;
  readonly toolName: string;
  readonly truncatedFields?: readonly string[];
}

export interface ProofWarning {
  readonly code: string;
  readonly message: string;
  readonly conversationId?: string;
  readonly lineNumber?: number;
  readonly transcriptPath?: string;
}

export interface ParentLineageEntry {
  readonly conversationId: string;
  readonly kind: AgentNodeKind;
  readonly typeName: string;
  readonly role?: string;
}

export interface MetadataProofPacket {
  readonly conversationId: string;
  readonly parentConversationId?: string;
  readonly parentLineage: readonly ParentLineageEntry[];
  readonly kind: AgentNodeKind;
  readonly status: AgentStatus;
  readonly liveStatus: LiveStatus;
  readonly statusSource: StatusSource;
  readonly typeName: string;
  readonly role?: string;
  readonly requestedModel?: string;
  readonly resolvedModel?: string;
  readonly parentModel?: string;
  readonly workspaceUris: readonly string[];
  readonly createdAt?: string;
  readonly lastSeenAt?: string;
  readonly transcriptMtime?: string;
  readonly transcriptPath: string;
  readonly transcriptUri: string;
  readonly lineCount: number;
  readonly depth: number;
  readonly omaProof: OmaAgentTypeProof;
  readonly invocationProof?: TranscriptProofRef;
  readonly killProof?: TranscriptProofRef;
  readonly warnings: readonly ProofWarning[];
}

export interface AgentNode {
  readonly conversationId: string;
  readonly parentConversationId?: string;
  readonly parentLineage: readonly ParentLineageEntry[];
  readonly kind: AgentNodeKind;
  readonly status: AgentStatus;
  readonly liveStatus: LiveStatus;
  readonly statusSource: StatusSource;
  readonly typeName: string;
  readonly role?: string;
  readonly requestedModel?: string;
  readonly resolvedModel?: string;
  readonly workspaceUris: readonly string[];
  readonly createdAt?: string;
  readonly lastSeenAt?: string;
  readonly omaProof: OmaAgentTypeProof;
  readonly proof: MetadataProofPacket;
  readonly children: AgentNode[];
}

export interface TeamFsmHistoryEntry {
  readonly step?: number;
  readonly from?: string;
  readonly to?: string;
  readonly event?: string;
  readonly actor?: string;
  readonly note?: string;
  readonly at?: string;
}

export interface TeamFsmSummary {
  readonly teamId: string;
  readonly filePath: string;
  readonly fileUri: string;
  readonly schemaVersion?: string;
  readonly preset?: string;
  readonly currentState: string;
  readonly output?: string;
  readonly iteration?: number;
  readonly qaRoundsCompleted?: number;
  readonly minFrontierRounds?: number;
  readonly maxIterations?: number;
  readonly prUrl?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly historyCount: number;
  readonly recentHistory: readonly TeamFsmHistoryEntry[];
}

export interface ComplianceNodeRef {
  readonly conversationId: string;
  readonly typeName: string;
  readonly role?: string;
}

export interface PolicyComplianceStatus {
  readonly compliant: boolean;
  readonly totalNodes: number;
  readonly ownedAgentCount: number;
  readonly registeredOmaCount: number;
  readonly workspaceRegisteredCount: number;
  readonly pluginRegisteredCount: number;
  readonly customDefinedCount: number;
  readonly unregisteredCount: number;
  readonly unregisteredNodes: readonly ComplianceNodeRef[];
  readonly customDefinedNodes: readonly ComplianceNodeRef[];
  readonly warnings: readonly string[];
}

export interface SessionSummary {
  readonly sessionId: string;
  readonly transcriptPath: string;
  readonly transcriptUri: string;
  readonly sizeBytes: number;
  readonly modifiedAt: string;
  readonly hasChildren: boolean;
  readonly childCount: number;
  readonly isLikelySubagent: boolean;
  readonly liveStatus: Exclude<LiveStatus, "killed">;
}

export interface SessionTreeStats {
  readonly nodeCount: number;
  readonly orchestratorCount: number;
  readonly subOrchestratorCount: number;
  readonly subagentCount: number;
  readonly runningCount: number;
  readonly idleCount: number;
  readonly killedCount: number;
  readonly maxDepthReached: number;
  readonly truncatedByLimits: boolean;
}

export interface SessionTreeResult {
  readonly sessionId: string;
  readonly root: AgentNode;
  readonly index: Map<string, AgentNode>;
  readonly teams: readonly TeamFsmSummary[];
  readonly warnings: readonly ProofWarning[];
  readonly stats: SessionTreeStats;
  readonly compliance: PolicyComplianceStatus;
  readonly registrySize: number;
  readonly loadedAt: string;
}

export interface ProofReaderOptions {
  readonly brainRoot?: string;
  /** Path to the OpenCode v2 SQLite database (`opencode.db`). Explicit path forces the OpenCode adapter. */
  readonly opencodeDbPath?: string;
  /** Session data source. `auto` (default) keeps Antigravity unless an OpenCode DB path/source is configured. */
  readonly sessionSource?: SessionSource;
  readonly omaAgentsRoot?: string;
  readonly workspaceAgentsRoot?: string;
  readonly workspacePluginsRoot?: string;
  readonly teamsRoot?: string;
  readonly allowedRoots?: readonly string[];
  readonly maxFileBytes?: number;
  readonly maxLineBytes?: number;
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxExcerptChars?: number;
  readonly maxTeamFileBytes?: number;
  readonly maxSessions?: number;
  readonly includeTeams?: boolean;
  readonly runningThresholdMs?: number;
  readonly nowMs?: number;
}

// ---------------------------------------------------------------------------
// Backlog & Dispatch Types
// ---------------------------------------------------------------------------

export type BacklogItemKind = "prompt" | "note";
export type BacklogItemStatus = "draft" | "held" | "sent";
export type DispatchMode = "existing" | "spawn-new-orchestrator";
export type SpawnScope = "nested-sub-orchestrator" | "new-session";

export type BacklogReplyTarget =
  | string
  | {
      readonly threadId?: string;
      readonly sessionId?: string;
      readonly agentId?: string;
      readonly label?: string;
    };

export type BacklogRecipient =
  | { readonly mode: "general" }
  | {
      readonly mode: "target";
      readonly conversationId: string;
      readonly role: string;
      readonly typeName: string;
      readonly syntaxToken: string;
    };

export interface BacklogItem {
  readonly id: string;
  readonly kind: BacklogItemKind;
  readonly title: string;
  readonly body: string;
  readonly status: BacklogItemStatus;
  readonly tags: readonly string[];
  readonly order: number;
  readonly dispatchMode: DispatchMode;
  readonly newOrchestratorRole?: string;
  readonly spawnScope?: SpawnScope;
  readonly recipient: BacklogRecipient;
  readonly threadId?: string;
  readonly linkedProjects?: readonly string[];
  readonly harnessKind?: HarnessKind;
  readonly replyTarget?: BacklogReplyTarget;
  readonly depth?: number;
  readonly isOrchestrator?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sentAt?: string;
}

export interface BacklogFilter {
  readonly status?: BacklogItemStatus;
  readonly kind?: BacklogItemKind;
  readonly tag?: string;
  readonly conversationId?: string;
  readonly dispatchMode?: DispatchMode;
  readonly query?: string;
  readonly threadId?: string;
  readonly linkedProject?: string;
  readonly harnessKind?: HarnessKind;
  readonly depth?: number;
  readonly isOrchestrator?: boolean;
}

export interface BacklogUpsertInput {
  readonly id?: string;
  readonly kind?: BacklogItemKind;
  readonly title: string;
  readonly body: string;
  readonly status?: BacklogItemStatus;
  readonly tags?: readonly string[];
  readonly order?: number;
  readonly dispatchMode?: DispatchMode;
  readonly newOrchestratorRole?: string;
  readonly spawnScope?: SpawnScope;
  readonly recipient?: BacklogRecipient;
  readonly threadId?: string;
  readonly linkedProjects?: readonly string[];
  readonly harnessKind?: HarnessKind;
  readonly replyTarget?: BacklogReplyTarget;
  readonly depth?: number;
  readonly isOrchestrator?: boolean;
  readonly sentAt?: string;
  readonly createdAt?: string;
}

// ---------------------------------------------------------------------------
// Recipient Resolution Types
// ---------------------------------------------------------------------------

export type RecipientResolutionStatus = "resolved" | "ambiguous" | "not_found" | "general";

export type DeliveryMode =
  | "send_message"
  | "parent_relay"
  | "general_session"
  | "spawn_new_sub_orchestrator";

export interface RecipientCandidate {
  readonly conversationId: string;
  readonly shortId: string;
  readonly parentConversationId?: string;
  readonly parentRole?: string;
  readonly parentLineage: readonly ParentLineageEntry[];
  readonly kind: AgentNodeKind;
  readonly typeName: string;
  readonly role: string;
  readonly omaStatus: OmaRegistryStatus;
  readonly status: AgentStatus;
  readonly liveStatus: LiveStatus;
  readonly childCount: number;
}

export interface RecipientResolution {
  readonly ok: boolean;
  readonly status: RecipientResolutionStatus;
  readonly rawInput: string;
  readonly command?: string;
  readonly token?: string;
  readonly delimiter?: "[]" | "{}";
  readonly body: string;
  readonly match?: RecipientCandidate;
  readonly candidates: readonly RecipientCandidate[];
  readonly parentLineage: readonly ParentLineageEntry[];
  readonly deliveryMode: DeliveryMode;
  readonly relayParentConversationId?: string;
  readonly relayHopConversationId?: string;
  readonly lcaConversationId?: string;
  readonly newOrchestratorRole?: string;
  readonly routingInstruction: string;
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------------------
// 12-Mode Stall Detection & Auto-Recovery Types
// ---------------------------------------------------------------------------

export type StallModeCode =
  | "NO_HEARTBEAT_ACTIVE"
  | "HUNG_TOOL_OR_COMMAND"
  | "ORPHANED_SUBAGENT_WAIT"
  | "UNCORRELATED_SPAWN_ZOMBIE"
  | "REPEATED_TOOL_ERROR_LOOP"
  | "REVIEW_OR_RALPH_LOOP_STAGNATION"
  | "INTER_PR_OR_QUEUE_IDLE_GAP"
  | "DEAD_RELAY_PATH"
  | "HUMAN_GATE_OR_EXTERNAL_BLOCK"
  | "CONTEXT_COMPACTION_OR_BUDGET_THRASH"
  | "TRANSCRIPT_GROWTH_OR_OVERSIZED_TRUNCATION"
  | "MUTUAL_WAIT_OR_CYCLIC_DEPENDENCY";

export type StallSeverity = "critical" | "high" | "medium" | "human_gate";

export type StallCategory =
  | "liveness"
  | "tooling"
  | "hierarchy"
  | "loop"
  | "queue"
  | "external"
  | "context";

export interface StallModeDefinition {
  readonly code: StallModeCode;
  readonly label: string;
  readonly category: StallCategory;
  readonly severity: StallSeverity;
  readonly autoRecoverable: boolean;
  readonly detectionSignature: string;
  readonly falsePositiveGuard: string;
  readonly resolutionPlaybook: string;
}

export interface StallFinding {
  readonly code: StallModeCode;
  readonly label: string;
  readonly severity: StallSeverity;
  readonly category: StallCategory;
  readonly autoRecoverable: boolean;
  readonly conversationId: string;
  readonly shortId: string;
  readonly role: string;
  readonly typeName: string;
  readonly kind: AgentNodeKind;
  readonly parentLineage: readonly ParentLineageEntry[];
  readonly transcriptPath: string;
  readonly lineNumber?: number;
  readonly evidenceSummary: string;
  readonly falsePositiveGuard: string;
  readonly resolutionPlaybook: string;
  readonly detectedAt: string;
}

export interface StallThresholds {
  readonly hungToolMs?: number;
  readonly silentSubagentMs?: number;
  readonly silentOrchestratorMs?: number;
  readonly zombieSpawnMs?: number;
  readonly errorLoopThreshold?: number;
  readonly reviewFailThreshold?: number;
  readonly pingPongThreshold?: number;
  readonly truncationBurstThreshold?: number;
  readonly humanGateQuestionMs?: number;
  readonly mutualWaitMs?: number;
  readonly queueIdleMs?: number;
  readonly highCacheReadTokens?: number;
}

export interface StallDetectionOptions {
  readonly nowMs?: number;
  readonly thresholds?: StallThresholds;
  readonly backlogItems?: readonly BacklogItem[];
  readonly workQueuePath?: string;
  readonly allowedRoots?: readonly string[];
  readonly tailWindowBytes?: number;
  readonly tailMaxLines?: number;
  readonly reviewPoliciesByNodeId?: Readonly<Record<string, { readonly ralphLoop: { readonly enabled: boolean; readonly minRounds: number; readonly maxIterations: number } }>>;
}

export interface StallNodeBadgeSummary {
  readonly severity: StallSeverity;
  readonly autoRecoverable: boolean;
  readonly codes: readonly StallModeCode[];
  readonly headline: string;
}

export interface StallSummary {
  readonly stalledCount: number;
  readonly autoRecoverableCount: number;
  readonly humanGateCount: number;
  readonly waitingOnChildrenCount: number;
  readonly stalledByNodeId: Record<string, StallNodeBadgeSummary>;
}

export interface StallRecoveryTarget {
  readonly conversationId: string;
  readonly shortId: string;
  readonly role: string;
  readonly typeName: string;
  readonly kind: AgentNodeKind;
  readonly parentLineage: readonly ParentLineageEntry[];
  readonly stallCodes: readonly StallModeCode[];
  readonly severity: StallSeverity;
  readonly evidenceSummary: string;
  readonly transcriptRef: string;
  readonly resolutionPlaybook: string;
}

export interface StallRecoveryPlan {
  readonly generatedAt: string;
  readonly sessionId: string;
  readonly spawnScope: SpawnScope;
  readonly sendMeta?: { readonly "com.google.antigravity/message": { readonly target: "new" } };
  readonly targetNodes: readonly StallRecoveryTarget[];
  readonly humanEscalations: readonly StallFinding[];
  readonly directive: string;
  readonly directiveBytes: number;
  readonly truncated: boolean;
}

export interface StallAuditReport {
  readonly sessionId: string;
  readonly auditedAt: string;
  readonly totalNodes: number;
  readonly healthyCount: number;
  readonly waitingOnChildrenCount: number;
  readonly killedCount: number;
  readonly stalledNodeCount: number;
  readonly autoRecoverableCount: number;
  readonly humanGateCount: number;
  readonly thresholds: Required<StallThresholds>;
  readonly findings: readonly StallFinding[];
  readonly humanEscalations: readonly StallFinding[];
  readonly waitingOnChildrenIds: readonly string[];
  readonly summary: StallSummary;
  readonly recoveryPlan: StallRecoveryPlan | null;
  readonly taxonomy?: readonly StallModeDefinition[];
}

// ---------------------------------------------------------------------------
// Scoped Review, QA Pipeline & Spawn-Policy Object Types
// ---------------------------------------------------------------------------

export type ReviewScopeType = "session" | "orchestrator" | "subagent";
export type ReviewPolicySource = "default" | ReviewScopeType;
export type ReviewPipelinePreset = "fast-3-pass" | "custom";
export type AllowedModelsPolicy = "gemini-only" | "inherit-session" | "custom";
export type SpawnHandoffRule = "auto" | "parent-relay-only" | "human-gate-required" | "deny";

export interface ReviewRalphLoopPolicy {
  readonly enabled: boolean;
  readonly minRounds: number;
  readonly currentRound: number;
  readonly maxIterations: number;
  readonly requireUnanimousPass: boolean;
}

export interface ReviewQaPipelinePolicy {
  readonly preset: ReviewPipelinePreset;
  readonly reviewers: readonly string[];
  readonly allowedModels: AllowedModelsPolicy;
  readonly requireInlinePrReviews: boolean;
  readonly requireVisualGate: boolean;
  readonly requireTestsGreen: boolean;
  readonly requireDesignerOnDevTeam: boolean;
  readonly requireFrontendOnDevTeam: boolean;
}

export interface ReviewGatesPolicy {
  readonly failClosed: boolean;
  readonly closeReopenLastCatch: boolean;
  readonly minPassingScore: number;
  readonly goldenUiFreeze: boolean;
  readonly autoSpawnStallDebugger: boolean;
}

export interface SpawnPolicy {
  readonly allowSpawnSubagents: boolean;
  readonly allowSpawnSubOrchestrators: boolean;
  readonly maxChildSubagents: number;
  readonly maxNestingDepth: number;
  readonly allowedAgentTypes: readonly string[];
  readonly handoffRule: SpawnHandoffRule;
  readonly requirePolicyInheritance: boolean;
}

export type ReviewCustomPropertyValue = string | number | boolean;

export interface ReviewPolicyProperties {
  readonly enabled: boolean;
  readonly ralphLoop: ReviewRalphLoopPolicy;
  readonly qaPipeline: ReviewQaPipelinePolicy;
  readonly gates: ReviewGatesPolicy;
  readonly spawnPolicy: SpawnPolicy;
  readonly customProperties: Record<string, ReviewCustomPropertyValue>;
  readonly notes: string;
}

export interface ReviewPolicyPatch {
  readonly enabled?: boolean;
  readonly ralphLoop?: Partial<ReviewRalphLoopPolicy>;
  readonly qaPipeline?: Partial<ReviewQaPipelinePolicy>;
  readonly gates?: Partial<ReviewGatesPolicy>;
  readonly spawnPolicy?: Partial<SpawnPolicy>;
  readonly customProperties?: Record<string, ReviewCustomPropertyValue>;
  readonly notes?: string;
}

export interface ReviewSettingsRecord {
  readonly scopeType: ReviewScopeType;
  readonly scopeId: string;
  readonly presetApplied?: Exclude<ReviewPipelinePreset, "custom">;
  readonly overrides: ReviewPolicyPatch;
  readonly updatedAt: string;
}

export interface ReviewPolicySources {
  readonly enabled: ReviewPolicySource;
  readonly ralphLoop: ReviewPolicySource;
  readonly qaPipeline: ReviewPolicySource;
  readonly gates: ReviewPolicySource;
  readonly spawnPolicy: ReviewPolicySource;
  readonly customProperties: ReviewPolicySource;
  readonly notes: ReviewPolicySource;
}

export interface ResolvedReviewSettings {
  readonly scopeType: ReviewScopeType;
  readonly scopeId: string;
  readonly hasOwnOverride: boolean;
  readonly ownOverrides: ReviewPolicyPatch;
  readonly effective: ReviewPolicyProperties;
  readonly sources: ReviewPolicySources;
  readonly updatedAt?: string;
}

export interface ReviewSummaryBadge {
  readonly scopeType: ReviewScopeType;
  readonly preset: ReviewPipelinePreset;
  readonly hasOwnOverride: boolean;
  readonly enabled: boolean;
  readonly minRounds: number;
  readonly currentRound: number;
  readonly maxIterations: number;
  readonly allowSpawnSubagents: boolean;
  readonly maxChildSubagents: number;
  readonly handoffRule: SpawnHandoffRule;
}

// ---------------------------------------------------------------------------
// Thread (linked_projects) / Depth-0 Session (= Orchestrator) Types
// ---------------------------------------------------------------------------

/**
 * A Depth-0 Session reference inside a Thread. Every Session is always an
 * Orchestrator (`depth: 0`, `isOrchestrator: true`) and stores no messages,
 * turns, context, model, or prompt state.
 */
export interface ThreadMember {
  readonly sessionId: string;
  readonly addedAt: string;
  readonly order: number;
  readonly alias?: string;
  readonly harnessKind?: HarnessKind;
  readonly depth: 0;
  readonly isOrchestrator: true;
}

/**
 * Meta-session Thread: a named, ordered collection of `linkedProjects` and
 * Depth-0 Orchestrator Sessions. Deliberately has NO `messages`, `turns`,
 * `context`, `model`, `prompt`, `tokens`, `memory`, `compaction`, or
 * `transcript` fields.
 */
export interface MetaThread {
  readonly id: string;
  readonly title: string;
  /** Alias of `title` for UI consumers that display Thread names. */
  readonly name: string;
  readonly linkedProjects: readonly string[];
  readonly harnessKind?: HarnessKind;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly order: number;
  readonly archived: boolean;
  readonly members: readonly ThreadMember[];
}

export interface ThreadFilter {
  readonly query?: string;
  readonly archived?: boolean;
  readonly includeArchived?: boolean;
  readonly sessionId?: string;
  readonly project?: string;
  readonly harnessKind?: HarnessKind;
}

export interface ThreadCreateInput {
  readonly id?: string;
  readonly title?: string;
  readonly name?: string;
  readonly linkedProjects?: readonly string[];
  readonly harnessKind?: HarnessKind;
  readonly archived?: boolean;
  readonly memberSessionIds?: readonly string[];
}

export interface ThreadUpdateInput {
  readonly title?: string;
  readonly name?: string;
  readonly linkedProjects?: readonly string[];
  readonly harnessKind?: HarnessKind;
  readonly archived?: boolean;
  readonly order?: number;
}

export interface ThreadMemberView extends ThreadMember {
  readonly exists: boolean;
  readonly title: string;
  readonly role?: string;
  readonly typeName?: string;
  readonly kind?: AgentNodeKind;
  readonly project?: string;
  readonly lastActivity?: string;
  readonly liveStatus: LiveStatus | "missing";
  readonly childCount?: number;
  readonly isLikelySubagent?: boolean;
}

export interface ThreadView extends Omit<MetaThread, "members"> {
  readonly members: readonly ThreadMemberView[];
  /** Sessions alias for the same Depth-0 orchestrator member views. */
  readonly sessions: readonly ThreadMemberView[];
  readonly memberCount: number;
  readonly liveMemberCount: number;
  readonly missingMemberCount: number;
  readonly lastActivity?: string;
}

export interface ThreadMemberMetadata {
  readonly sessionId: string;
  readonly exists: boolean;
  readonly title: string;
  readonly role?: string;
  readonly typeName?: string;
  readonly kind?: AgentNodeKind;
  readonly project?: string;
  readonly lastActivity?: string;
  readonly liveStatus: LiveStatus | "missing";
  readonly childCount?: number;
  readonly isLikelySubagent?: boolean;
}

export interface ThreadReconcileResult {
  readonly threads: readonly MetaThread[];
  readonly removedCount: number;
  readonly affectedThreadIds: readonly string[];
}
