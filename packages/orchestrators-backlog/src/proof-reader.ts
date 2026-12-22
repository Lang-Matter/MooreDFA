import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadOmaRegistry } from "./oma-registry.ts";
import {
  buildOpencodeTree,
  getDefaultOpencodeAgentsRoot,
  listOpencodeSessions,
  resolveSessionSource,
  type ResolvedSessionSource,
} from "./opencode-reader.ts";
import {
  SecurityError,
  assertContainedPath,
  isValidSessionId,
  isValidUuid,
  redactSecrets,
  safeJsonParse,
  safeParseJsonStringArray,
  safeUnquoteJsonArg,
  sha256Hex,
  toFileUri,
} from "./security.ts";
import type {
  AgentNode,
  AgentNodeKind,
  AgentStatus,
  ComplianceNodeRef,
  LiveStatus,
  MetadataProofPacket,
  OmaAgentEntry,
  OmaAgentTypeProof,
  ParentLineageEntry,
  PolicyComplianceStatus,
  ProofReaderOptions,
  ProofWarning,
  SessionSummary,
  SessionTreeResult,
  SessionTreeStats,
  StatusSource,
  TeamFsmHistoryEntry,
  TeamFsmSummary,
  TranscriptProofRef,
} from "./types.ts";

const CHUNK_SIZE = 65_536;
const DEFAULT_MAX_FILE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_LINE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_NODES = 200;
const DEFAULT_MAX_EXCERPT_CHARS = 1024;
const DEFAULT_MAX_TEAM_FILE_BYTES = 512 * 1024;
const DEFAULT_MAX_SESSIONS = 200;
const DEFAULT_RUNNING_THRESHOLD_MS = 90_000;
const MAX_PROBE_SESSIONS = 50;
const MAX_TOTAL_PROBE_BYTES = 24 * 1024 * 1024;
const MAX_RECENT_HISTORY = 10;
const CREATED_SUBAGENT_MARKER = "Created the following subagent:";
const CREATED_SUBAGENT_LINE_REGEX = /(?:^|\r?\n)[ \t]*Created the following subagent:/;
const ORCHESTRATOR_NAME_REGEX = /orchestrator/i;

interface RawToolCall {
  readonly name?: unknown;
  readonly args?: Record<string, unknown>;
}

interface RawTranscriptRow {
  readonly type?: unknown;
  readonly created_at?: unknown;
  readonly model?: unknown;
  readonly content?: unknown;
  readonly text?: unknown;
  readonly tool_calls?: unknown;
  readonly truncated_fields?: unknown;
}

interface DefinedSubagentRecord {
  readonly name: string;
  readonly description?: string;
  readonly lineNumber: number;
  readonly proof: TranscriptProofRef;
}

interface PendingInvoke {
  readonly typeName: string;
  readonly role?: string;
  readonly requestedModel?: string;
  readonly parentModel?: string;
  readonly createdAt?: string;
  readonly proof: TranscriptProofRef;
}

interface CreatedChildRecord {
  readonly conversationId: string;
  readonly typeName: string;
  readonly role?: string;
  readonly requestedModel?: string;
  readonly parentModel?: string;
  readonly workspaceUris: readonly string[];
  readonly createdAt?: string;
  readonly invocationProof: TranscriptProofRef;
  killProof?: TranscriptProofRef;
}

interface ParsedTranscript {
  readonly conversationId: string;
  readonly transcriptPath: string;
  readonly transcriptUri: string;
  readonly exists: boolean;
  readonly mtimeMs?: number;
  readonly mtimeIso?: string;
  readonly lineCount: number;
  readonly createdAt?: string;
  readonly lastSeenAt?: string;
  readonly resolvedModel?: string;
  readonly definedTypes: Map<string, DefinedSubagentRecord>;
  readonly children: CreatedChildRecord[];
  readonly lastMessageAt: Map<string, string>;
  readonly warnings: ProofWarning[];
}

interface NormalizedOptions {
  readonly brainRoot: string;
  readonly brainAllowedRoots: readonly string[];
  readonly resolvedSource: ResolvedSessionSource;
  readonly omaAgentsRoot?: string;
  readonly workspaceAgentsRoot?: string;
  readonly workspacePluginsRoot?: string;
  readonly teamsRoot?: string;
  readonly allowedRoots?: readonly string[];
  readonly maxFileBytes: number;
  readonly maxLineBytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxExcerptChars: number;
  readonly maxTeamFileBytes: number;
  readonly maxSessions: number;
  readonly includeTeams: boolean;
  readonly runningThresholdMs: number;
  readonly nowMs: number;
}

export function getDefaultBrainRoot(): string {
  return path.join(os.homedir(), ".gemini", "antigravity", "brain");
}

function normalizeOptions(options: ProofReaderOptions = {}): NormalizedOptions {
  const brainRoot = options.brainRoot ?? getDefaultBrainRoot();
  const derivedTeamsRoot =
    options.teamsRoot ??
    (options.workspaceAgentsRoot !== undefined &&
    path.basename(options.workspaceAgentsRoot) === "agents" &&
    path.basename(path.dirname(options.workspaceAgentsRoot)) === ".agents"
      ? path.join(path.dirname(options.workspaceAgentsRoot), "state", "teams")
      : undefined);

  return {
    brainRoot,
    brainAllowedRoots: options.allowedRoots ?? [brainRoot],
    resolvedSource: resolveSessionSource(options),
    ...(options.omaAgentsRoot !== undefined ? { omaAgentsRoot: options.omaAgentsRoot } : {}),
    ...(options.workspaceAgentsRoot !== undefined ? { workspaceAgentsRoot: options.workspaceAgentsRoot } : {}),
    ...(options.workspacePluginsRoot !== undefined ? { workspacePluginsRoot: options.workspacePluginsRoot } : {}),
    ...(derivedTeamsRoot !== undefined ? { teamsRoot: derivedTeamsRoot } : {}),
    ...(options.allowedRoots !== undefined ? { allowedRoots: options.allowedRoots } : {}),
    maxFileBytes: options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
    maxLineBytes: options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES,
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxNodes: options.maxNodes ?? DEFAULT_MAX_NODES,
    maxExcerptChars: options.maxExcerptChars ?? DEFAULT_MAX_EXCERPT_CHARS,
    maxTeamFileBytes: options.maxTeamFileBytes ?? DEFAULT_MAX_TEAM_FILE_BYTES,
    maxSessions: options.maxSessions ?? DEFAULT_MAX_SESSIONS,
    includeTeams: options.includeTeams ?? true,
    runningThresholdMs: options.runningThresholdMs ?? DEFAULT_RUNNING_THRESHOLD_MS,
    nowMs: options.nowMs ?? Date.now(),
  };
}

function buildTranscriptPath(brainRoot: string, conversationId: string): string {
  return path.join(brainRoot, conversationId, ".system_generated", "logs", "transcript.jsonl");
}

function redactAndTruncate(text: string, maxChars: number): string {
  // Always redact secrets BEFORE truncating so partial secret prefixes cannot leak.
  const redacted = redactSecrets(text);
  if (redacted.length <= maxChars) {
    return redacted;
  }
  return `${redacted.slice(0, Math.max(0, maxChars - 1))}…`;
}

function extractStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) {
    return [];
  }
  return val.filter((item): item is string => typeof item === "string");
}

function makeProofRef(
  transcriptPath: string,
  transcriptUri: string,
  lineNumber: number,
  byteOffset: number,
  lineBytes: Uint8Array,
  lineText: string,
  toolName: string,
  maxExcerptChars: number,
  truncatedFields: readonly string[],
): TranscriptProofRef {
  return {
    transcriptPath,
    transcriptUri,
    lineNumber,
    byteOffset,
    byteLength: lineBytes.length,
    sha256ExcerptHash: sha256Hex(lineBytes),
    rawExcerptRedacted: redactAndTruncate(lineText, maxExcerptChars),
    toolName,
    ...(truncatedFields.length > 0 ? { truncatedFields } : {}),
  };
}

function extractJsonObjectAfterMarker(text: string, marker: string): string | null {
  const markerIdx = text.indexOf(marker);
  if (markerIdx === -1) {
    return null;
  }
  const startIdx = text.indexOf("{", markerIdx + marker.length);
  if (startIdx === -1) {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return text.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

interface TranscriptLineEvent {
  readonly lineNumber: number;
  readonly byteOffset: number;
  readonly bytes: Uint8Array;
}

function streamTranscriptLines(
  canonicalPath: string,
  conversationId: string,
  maxFileBytes: number,
  maxLineBytes: number,
  warnings: ProofWarning[],
  onLine: (event: TranscriptLineEvent) => void,
): { readonly exists: boolean; readonly lineCount: number; readonly mtimeMs?: number; readonly mtimeIso?: string } {
  let fd: number | undefined;
  try {
    fd = fs.openSync(canonicalPath, "r");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return { exists: false, lineCount: 0 };
    }
    warnings.push({
      code: "TRANSCRIPT_OPEN_FAILED",
      message: error instanceof Error ? error.message : String(error),
      conversationId,
      transcriptPath: canonicalPath,
    });
    return { exists: false, lineCount: 0 };
  }

  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      warnings.push({
        code: "TRANSCRIPT_NOT_REGULAR_FILE",
        message: "Transcript path is not a regular file",
        conversationId,
        transcriptPath: canonicalPath,
      });
      return { exists: false, lineCount: 0 };
    }
    if (stat.size > maxFileBytes) {
      warnings.push({
        code: "FILE_TOO_LARGE",
        message: `Transcript exceeds maxFileBytes (${stat.size} > ${maxFileBytes})`,
        conversationId,
        transcriptPath: canonicalPath,
      });
      return { exists: true, lineCount: 0, mtimeMs: stat.mtimeMs, mtimeIso: stat.mtime.toISOString() };
    }

    const chunkBuf = Buffer.allocUnsafe(CHUNK_SIZE);
    let filePos = 0;
    let bomChecked = false;
    let bomPrefix: number[] = [];

    let lineNumber = 1;
    let lineStartOffset = 0;
    let lineChunks: Buffer[] = [];
    let lineAccumBytes = 0;
    let discardingOversized = false;
    let seenAnyByteAfterLastNl = false;

    const emitCurrentLine = (): void => {
      if (discardingOversized) {
        discardingOversized = false;
        lineChunks = [];
        lineAccumBytes = 0;
        return;
      }
      let combined = lineChunks.length === 1 ? lineChunks[0]! : Buffer.concat(lineChunks, lineAccumBytes);
      lineChunks = [];
      lineAccumBytes = 0;
      if (combined.length > 0 && combined[combined.length - 1] === 0x0d) {
        combined = combined.subarray(0, combined.length - 1);
      }
      onLine({
        lineNumber,
        byteOffset: lineStartOffset,
        bytes: combined,
      });
    };

    const feedBytes = (slice: Buffer, sliceStartOffset: number): void => {
      let cursor = 0;
      while (cursor < slice.length) {
        const nlIdx = slice.indexOf(0x0a, cursor);
        if (nlIdx === -1) {
          const partLen = slice.length - cursor;
          seenAnyByteAfterLastNl = true;
          if (!discardingOversized) {
            if (lineAccumBytes + partLen > maxLineBytes) {
              discardingOversized = true;
              lineChunks = [];
              lineAccumBytes = 0;
              warnings.push({
                code: "LINE_TOO_LARGE",
                message: `Skipped line ${lineNumber} exceeding maxLineBytes (${maxLineBytes})`,
                conversationId,
                lineNumber,
                transcriptPath: canonicalPath,
              });
            } else {
              lineChunks.push(Buffer.from(slice.subarray(cursor)));
              lineAccumBytes += partLen;
            }
          }
          break;
        }

        const partLen = nlIdx - cursor;
        if (!discardingOversized && partLen > 0) {
          if (lineAccumBytes + partLen > maxLineBytes) {
            discardingOversized = true;
            lineChunks = [];
            lineAccumBytes = 0;
            warnings.push({
              code: "LINE_TOO_LARGE",
              message: `Skipped line ${lineNumber} exceeding maxLineBytes (${maxLineBytes})`,
              conversationId,
              lineNumber,
              transcriptPath: canonicalPath,
            });
          } else {
            lineChunks.push(Buffer.from(slice.subarray(cursor, nlIdx)));
            lineAccumBytes += partLen;
          }
        }
        emitCurrentLine();
        lineNumber++;
        lineStartOffset = sliceStartOffset + nlIdx + 1;
        seenAnyByteAfterLastNl = false;
        cursor = nlIdx + 1;
      }
    };

    while (true) {
      const bytesRead = fs.readSync(fd, chunkBuf, 0, CHUNK_SIZE, filePos);
      if (bytesRead === 0) {
        break;
      }
      let data = chunkBuf.subarray(0, bytesRead);
      let dataStartOffset = filePos;
      filePos += bytesRead;

      if (!bomChecked) {
        const needed = 3 - bomPrefix.length;
        const take = Math.min(needed, data.length);
        for (let i = 0; i < take; i++) {
          bomPrefix.push(data[i]!);
        }
        data = data.subarray(take);
        if (bomPrefix.length === 3) {
          bomChecked = true;
          if (bomPrefix[0] === 0xef && bomPrefix[1] === 0xbb && bomPrefix[2] === 0xbf) {
            lineStartOffset = 3;
            dataStartOffset = 3;
          } else {
            feedBytes(Buffer.from(bomPrefix), 0);
            dataStartOffset = 3;
          }
          bomPrefix = [];
        } else {
          continue;
        }
      }

      if (data.length > 0) {
        feedBytes(data, dataStartOffset);
      }
    }

    if (!bomChecked && bomPrefix.length > 0) {
      feedBytes(Buffer.from(bomPrefix), 0);
      bomPrefix = [];
    }

    let finalLineCount = lineNumber - 1;
    if (seenAnyByteAfterLastNl || discardingOversized) {
      emitCurrentLine();
      finalLineCount = lineNumber;
    }

    return { exists: true, lineCount: finalLineCount, mtimeMs: stat.mtimeMs, mtimeIso: stat.mtime.toISOString() };
  } finally {
    fs.closeSync(fd);
  }
}

function parseTranscriptFile(conversationId: string, options: NormalizedOptions): ParsedTranscript {
  const candidatePath = buildTranscriptPath(options.brainRoot, conversationId);
  const warnings: ProofWarning[] = [];
  const definedTypes = new Map<string, DefinedSubagentRecord>();
  const pendingInvokes: PendingInvoke[] = [];
  const children: CreatedChildRecord[] = [];
  const childrenById = new Map<string, CreatedChildRecord>();
  const lastMessageAt = new Map<string, string>();

  let canonicalPath: string;
  try {
    canonicalPath = assertContainedPath(candidatePath, options.brainAllowedRoots);
  } catch (error) {
    warnings.push({
      code: error instanceof SecurityError ? error.code : "CONTAINMENT_REJECTED",
      message: error instanceof Error ? error.message : String(error),
      conversationId,
      transcriptPath: candidatePath,
    });
    return {
      conversationId,
      transcriptPath: candidatePath,
      transcriptUri: "",
      exists: false,
      lineCount: 0,
      definedTypes,
      children,
      lastMessageAt,
      warnings,
    };
  }

  const transcriptUri = toFileUri(canonicalPath);
  let createdAt: string | undefined;
  let lastSeenAt: string | undefined;
  let resolvedModel: string | undefined;

  const streamResult = streamTranscriptLines(
    canonicalPath,
    conversationId,
    options.maxFileBytes,
    options.maxLineBytes,
    warnings,
    ({ lineNumber, byteOffset, bytes }) => {
      const lineText = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
      if (lineText.trim().length === 0) {
        return;
      }

      let row: RawTranscriptRow;
      try {
        const parsed = safeJsonParse<unknown>(lineText);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          warnings.push({
            code: "INVALID_LINE_SHAPE",
            message: `Skipped non-object JSON line ${lineNumber}`,
            conversationId,
            lineNumber,
            transcriptPath: canonicalPath,
          });
          return;
        }
        row = parsed as RawTranscriptRow;
      } catch (error) {
        warnings.push({
          code: error instanceof SecurityError ? error.code : "MALFORMED_LINE",
          message: `Skipped line ${lineNumber}: ${error instanceof Error ? error.message : String(error)}`,
          conversationId,
          lineNumber,
          transcriptPath: canonicalPath,
        });
        return;
      }

      const rowCreatedAt = typeof row.created_at === "string" ? row.created_at : undefined;
      if (rowCreatedAt !== undefined) {
        if (createdAt === undefined) {
          createdAt = rowCreatedAt;
        }
        lastSeenAt = rowCreatedAt;
      }
      const rowModel = typeof row.model === "string" ? row.model : undefined;
      if (rowModel !== undefined && resolvedModel === undefined) {
        resolvedModel = rowModel;
      }
      const truncatedFields = extractStringArray(row.truncated_fields);

      const toolCalls = Array.isArray(row.tool_calls) ? (row.tool_calls as RawToolCall[]) : [];
      for (const tc of toolCalls) {
        if (tc === null || typeof tc !== "object") {
          continue;
        }
        const toolName = typeof tc.name === "string" ? tc.name : "";
        const args = tc.args !== null && typeof tc.args === "object" && !Array.isArray(tc.args) ? tc.args : {};

        if (toolName === "define_subagent") {
          const name = safeUnquoteJsonArg(args.Name);
          if (name === undefined || name.length === 0) {
            warnings.push({
              code: "DEFINE_SUBAGENT_MISSING_NAME",
              message: `define_subagent call at line ${lineNumber} lacked a valid Name`,
              conversationId,
              lineNumber,
              transcriptPath: canonicalPath,
            });
            continue;
          }
          const rawDesc = safeUnquoteJsonArg(args.Description);
          const proof = makeProofRef(
            canonicalPath,
            transcriptUri,
            lineNumber,
            byteOffset,
            bytes,
            lineText,
            "define_subagent",
            options.maxExcerptChars,
            truncatedFields,
          );
          definedTypes.set(name, {
            name,
            ...(rawDesc !== undefined && rawDesc.length > 0 ? { description: redactAndTruncate(rawDesc, 280) } : {}),
            lineNumber,
            proof,
          });
        } else if (toolName === "invoke_subagent") {
          const typeName = safeUnquoteJsonArg(args.TypeName) ?? "unknown";
          const role = safeUnquoteJsonArg(args.Role);
          const requestedModel = safeUnquoteJsonArg(args.Model);
          const proof = makeProofRef(
            canonicalPath,
            transcriptUri,
            lineNumber,
            byteOffset,
            bytes,
            lineText,
            "invoke_subagent",
            options.maxExcerptChars,
            truncatedFields,
          );
          pendingInvokes.push({
            typeName,
            ...(role !== undefined && role.length > 0 ? { role } : {}),
            ...(requestedModel !== undefined && requestedModel.length > 0 ? { requestedModel } : {}),
            ...(rowModel !== undefined ? { parentModel: rowModel } : {}),
            ...(rowCreatedAt !== undefined ? { createdAt: rowCreatedAt } : {}),
            proof,
          });
        } else if (toolName === "manage_subagents") {
          const action = safeUnquoteJsonArg(args.Action)?.toLowerCase();
          if (action === "kill" || action === "kill_all") {
            const proof = makeProofRef(
              canonicalPath,
              transcriptUri,
              lineNumber,
              byteOffset,
              bytes,
              lineText,
              "manage_subagents",
              options.maxExcerptChars,
              truncatedFields,
            );
            if (action === "kill_all") {
              for (const child of children) {
                if (child.killProof === undefined) {
                  child.killProof = proof;
                }
              }
            } else {
              const ids = safeParseJsonStringArray(args.ConversationIds);
              for (const rawId of ids) {
                const target = childrenById.get(rawId.toLowerCase());
                if (target !== undefined && target.killProof === undefined) {
                  target.killProof = proof;
                }
              }
            }
          }
        } else if (toolName === "send_message") {
          const recipient = safeUnquoteJsonArg(args.Recipient);
          if (recipient !== undefined && isValidUuid(recipient) && rowCreatedAt !== undefined) {
            lastMessageAt.set(recipient.toLowerCase(), rowCreatedAt);
          }
        }
      }

      const contentText =
        typeof row.content === "string" ? row.content : typeof row.text === "string" ? row.text : "";
      if (row.type === "GENERIC" && CREATED_SUBAGENT_LINE_REGEX.test(contentText)) {
        const markerMatch = CREATED_SUBAGENT_LINE_REGEX.exec(contentText);
        const markerSlice = markerMatch ? contentText.slice(markerMatch.index) : contentText;
        const jsonSlice = extractJsonObjectAfterMarker(markerSlice, CREATED_SUBAGENT_MARKER);
        if (jsonSlice === null) {
          warnings.push({
            code: "MALFORMED_SUBAGENT_RESULT",
            message: `Could not extract JSON payload after subagent creation marker at line ${lineNumber}`,
            conversationId,
            lineNumber,
            transcriptPath: canonicalPath,
          });
          return;
        }

        let payload: { conversationId?: unknown; workspaceUris?: unknown };
        try {
          const parsedPayload = safeJsonParse<unknown>(jsonSlice);
          if (parsedPayload === null || typeof parsedPayload !== "object" || Array.isArray(parsedPayload)) {
            throw new Error("payload is not an object");
          }
          payload = parsedPayload as { conversationId?: unknown; workspaceUris?: unknown };
        } catch (error) {
          warnings.push({
            code: error instanceof SecurityError ? error.code : "MALFORMED_SUBAGENT_RESULT",
            message: `Failed to parse subagent creation payload at line ${lineNumber}: ${error instanceof Error ? error.message : String(error)}`,
            conversationId,
            lineNumber,
            transcriptPath: canonicalPath,
          });
          return;
        }

        if (!isValidUuid(payload.conversationId)) {
          warnings.push({
            code: "INVALID_CHILD_UUID",
            message: `Subagent creation result at line ${lineNumber} contained an invalid conversationId`,
            conversationId,
            lineNumber,
            transcriptPath: canonicalPath,
          });
          return;
        }

        const matched = pendingInvokes.shift();
        if (matched === undefined) {
          warnings.push({
            code: "ORPHAN_SUBAGENT_RESULT",
            message: `Subagent creation result at line ${lineNumber} had no preceding invoke_subagent call`,
            conversationId,
            lineNumber,
            transcriptPath: canonicalPath,
          });
          return;
        }

        const childRecord: CreatedChildRecord = {
          conversationId: payload.conversationId,
          typeName: matched.typeName,
          ...(matched.role !== undefined ? { role: matched.role } : {}),
          ...(matched.requestedModel !== undefined ? { requestedModel: matched.requestedModel } : {}),
          ...(matched.parentModel !== undefined ? { parentModel: matched.parentModel } : {}),
          workspaceUris: extractStringArray(payload.workspaceUris).map((uri) => redactSecrets(uri)),
          ...(matched.createdAt !== undefined
            ? { createdAt: matched.createdAt }
            : rowCreatedAt !== undefined
              ? { createdAt: rowCreatedAt }
              : {}),
          invocationProof: matched.proof,
        };

        children.push(childRecord);
        childrenById.set(childRecord.conversationId.toLowerCase(), childRecord);
      }
    },
  );

  for (const leftover of pendingInvokes) {
    warnings.push({
      code: "UNCORRELATED_INVOKE",
      message: `invoke_subagent for '${leftover.typeName}' at line ${leftover.proof.lineNumber} had no matching creation result`,
      conversationId,
      lineNumber: leftover.proof.lineNumber,
      transcriptPath: canonicalPath,
    });
  }

  return {
    conversationId,
    transcriptPath: canonicalPath,
    transcriptUri,
    exists: streamResult.exists,
    ...(streamResult.mtimeMs !== undefined ? { mtimeMs: streamResult.mtimeMs } : {}),
    ...(streamResult.mtimeIso !== undefined ? { mtimeIso: streamResult.mtimeIso } : {}),
    lineCount: streamResult.lineCount,
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
    ...(resolvedModel !== undefined ? { resolvedModel } : {}),
    definedTypes,
    children,
    lastMessageAt,
    warnings,
  };
}

function resolveOmaProof(
  typeName: string,
  registry: Map<string, OmaAgentEntry>,
  parentDefinedTypes?: Map<string, DefinedSubagentRecord>,
): OmaAgentTypeProof {
  const registered = registry.get(typeName);
  if (registered !== undefined) {
    const status =
      registered.source === "oma-host"
        ? "oma-registered"
        : registered.source === "workspace"
          ? "workspace-registered"
          : "plugin-registered";
    return {
      typeName,
      status,
      definitionPath: registered.filePath,
      definitionUri: registered.fileUri,
      description: registered.description,
      definitionHash: registered.sha256FileHash,
    };
  }

  const custom = parentDefinedTypes?.get(typeName);
  if (custom !== undefined) {
    return {
      typeName,
      status: "custom-defined",
      ...(custom.description !== undefined ? { description: custom.description } : {}),
      definedAtLine: custom.lineNumber,
      definedInTranscriptPath: custom.proof.transcriptPath,
      definedInTranscriptUri: custom.proof.transcriptUri,
    };
  }

  return {
    typeName,
    status: "unregistered",
  };
}

function pickLaterTimestamp(a?: string, b?: string): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isNaN(aMs) || Number.isNaN(bMs)) {
    return b;
  }
  return bMs >= aMs ? b : a;
}

function deriveLiveStatus(
  status: AgentStatus,
  exists: boolean,
  mtimeMs: number | undefined,
  nowMs: number,
  runningThresholdMs: number,
): { readonly liveStatus: LiveStatus; readonly statusSource: StatusSource } {
  if (status === "killed") {
    return { liveStatus: "killed", statusSource: "kill-proof" };
  }
  if (!exists || mtimeMs === undefined) {
    return { liveStatus: "idle", statusSource: "missing" };
  }
  const ageMs = nowMs - mtimeMs;
  if (ageMs <= runningThresholdMs) {
    return { liveStatus: "running", statusSource: "transcript-mtime" };
  }
  return { liveStatus: "idle", statusSource: "transcript-mtime" };
}

function loadTeamSummaries(options: NormalizedOptions, warnings: ProofWarning[]): TeamFsmSummary[] {
  if (!options.includeTeams || options.teamsRoot === undefined || !fs.existsSync(options.teamsRoot)) {
    return [];
  }

  const allowedRoots = options.allowedRoots ?? [options.teamsRoot];
  let canonicalDir: string;
  try {
    canonicalDir = assertContainedPath(options.teamsRoot, allowedRoots);
  } catch (error) {
    warnings.push({
      code: "TEAMS_DIR_CONTAINMENT_REJECTED",
      message: error instanceof Error ? error.message : String(error),
      transcriptPath: options.teamsRoot,
    });
    return [];
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(canonicalDir, { withFileTypes: true });
  } catch {
    return [];
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));
  const summaries: TeamFsmSummary[] = [];

  for (const entry of entries) {
    if (!entry.name.toLowerCase().endsWith(".json") || entry.isDirectory()) {
      continue;
    }
    const candidatePath = path.join(canonicalDir, entry.name);
    let canonicalPath: string;
    try {
      canonicalPath = assertContainedPath(candidatePath, allowedRoots);
    } catch (error) {
      warnings.push({
        code: "TEAM_FILE_CONTAINMENT_REJECTED",
        message: error instanceof Error ? error.message : String(error),
        transcriptPath: candidatePath,
      });
      continue;
    }

    let fd: number | undefined;
    try {
      fd = fs.openSync(canonicalPath, "r");
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) {
        continue;
      }
      if (stat.size > options.maxTeamFileBytes) {
        warnings.push({
          code: "TEAM_FILE_TOO_LARGE",
          message: `Skipped team FSM file exceeding ${options.maxTeamFileBytes} bytes`,
          transcriptPath: canonicalPath,
        });
        continue;
      }
      const buf = Buffer.alloc(stat.size);
      let readTotal = 0;
      while (readTotal < stat.size) {
        const n = fs.readSync(fd, buf, readTotal, stat.size - readTotal, readTotal);
        if (n === 0) break;
        readTotal += n;
      }
      const raw = (readTotal === buf.length ? buf : buf.subarray(0, readTotal)).toString("utf8").replace(/^\uFEFF/, "");
      const parsed = safeJsonParse<unknown>(raw);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        warnings.push({
          code: "TEAM_FILE_INVALID",
          message: `Skipped non-object team FSM JSON: ${entry.name}`,
          transcriptPath: canonicalPath,
        });
        continue;
      }
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.teamId !== "string" || typeof obj.currentState !== "string") {
        warnings.push({
          code: "TEAM_FILE_MISSING_FIELDS",
          message: `Skipped team FSM JSON missing teamId/currentState: ${entry.name}`,
          transcriptPath: canonicalPath,
        });
        continue;
      }

      const rawHistory = Array.isArray(obj.history) ? obj.history : [];
      const recentHistory: TeamFsmHistoryEntry[] = rawHistory
        .slice(-MAX_RECENT_HISTORY)
        .filter((item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item))
        .map((item) => ({
          ...(typeof item.step === "number" ? { step: item.step } : {}),
          ...(typeof item.from === "string" ? { from: item.from } : {}),
          ...(typeof item.to === "string" ? { to: item.to } : {}),
          ...(typeof item.event === "string" ? { event: item.event } : {}),
          ...(typeof item.actor === "string" ? { actor: item.actor } : {}),
          ...(typeof item.note === "string" ? { note: redactSecrets(item.note) } : {}),
          ...(typeof item.at === "string" ? { at: item.at } : {}),
        }));

      summaries.push({
        teamId: redactSecrets(obj.teamId),
        filePath: canonicalPath,
        fileUri: toFileUri(canonicalPath),
        currentState: redactSecrets(obj.currentState),
        historyCount: rawHistory.length,
        recentHistory,
        ...(typeof obj.schemaVersion === "string" ? { schemaVersion: obj.schemaVersion } : {}),
        ...(typeof obj.preset === "string" ? { preset: obj.preset } : {}),
        ...(typeof obj.output === "string" ? { output: redactSecrets(obj.output) } : {}),
        ...(typeof obj.iteration === "number" ? { iteration: obj.iteration } : {}),
        ...(typeof obj.qaRoundsCompleted === "number" ? { qaRoundsCompleted: obj.qaRoundsCompleted } : {}),
        ...(typeof obj.minFrontierRounds === "number" ? { minFrontierRounds: obj.minFrontierRounds } : {}),
        ...(typeof obj.maxIterations === "number" ? { maxIterations: obj.maxIterations } : {}),
        ...(typeof obj.prUrl === "string" ? { prUrl: redactSecrets(obj.prUrl) } : {}),
        ...(typeof obj.createdAt === "string" ? { createdAt: obj.createdAt } : {}),
        ...(typeof obj.updatedAt === "string" ? { updatedAt: obj.updatedAt } : {}),
      });
    } catch (error) {
      warnings.push({
        code: error instanceof SecurityError ? error.code : "TEAM_FILE_READ_FAILED",
        message: error instanceof Error ? error.message : String(error),
        transcriptPath: canonicalPath,
      });
    } finally {
      if (fd !== undefined) {
        fs.closeSync(fd);
      }
    }
  }

  return summaries;
}

function buildAgentNode(
  conversationId: string,
  depth: number,
  options: NormalizedOptions,
  registry: Map<string, OmaAgentEntry>,
  visited: Set<string>,
  index: Map<string, AgentNode>,
  globalWarnings: ProofWarning[],
  state: { nodeCount: number; maxDepthReached: number; truncatedByLimits: boolean },
  ancestors: readonly ParentLineageEntry[],
  meta?: {
    readonly parentConversationId: string;
    readonly childRecord: CreatedChildRecord;
    readonly parentDefinedTypes: Map<string, DefinedSubagentRecord>;
    readonly parentLastMessageAt?: string;
  },
): AgentNode {
  visited.add(conversationId);
  state.nodeCount++;
  if (depth > state.maxDepthReached) {
    state.maxDepthReached = depth;
  }

  const parsed = parseTranscriptFile(conversationId, options);
  globalWarnings.push(...parsed.warnings);

  const isRoot = meta === undefined;
  const typeName = isRoot ? "orchestrator" : meta.childRecord.typeName;
  const role = isRoot ? "Root Orchestrator" : meta.childRecord.role;
  const tentativeKind: AgentNodeKind = isRoot
    ? "orchestrator"
    : parsed.children.length > 0 || ORCHESTRATOR_NAME_REGEX.test(typeName)
      ? "sub-orchestrator"
      : "subagent";

  const selfLineageEntry: ParentLineageEntry = {
    conversationId,
    kind: tentativeKind,
    typeName,
    ...(role !== undefined ? { role } : {}),
  };
  const parentLineage: readonly ParentLineageEntry[] = [...ancestors, selfLineageEntry];

  const children: AgentNode[] = [];
  if (parsed.children.length > 0) {
    for (const childRecord of parsed.children) {
      if (visited.has(childRecord.conversationId)) {
        globalWarnings.push({
          code: "CYCLE_DETECTED",
          message: `Skipped cyclic reference to conversation ${childRecord.conversationId}`,
          conversationId,
          lineNumber: childRecord.invocationProof.lineNumber,
          transcriptPath: parsed.transcriptPath,
        });
        continue;
      }
      if (depth + 1 > options.maxDepth) {
        state.truncatedByLimits = true;
        globalWarnings.push({
          code: "MAX_DEPTH_REACHED",
          message: `Stopped recursion at depth ${depth} (maxDepth=${options.maxDepth}) for ${childRecord.conversationId}`,
          conversationId: childRecord.conversationId,
          transcriptPath: parsed.transcriptPath,
        });
        continue;
      }
      if (state.nodeCount >= options.maxNodes) {
        state.truncatedByLimits = true;
        globalWarnings.push({
          code: "MAX_NODES_REACHED",
          message: `Stopped recursion at ${state.nodeCount} nodes (maxNodes=${options.maxNodes})`,
          conversationId: childRecord.conversationId,
          transcriptPath: parsed.transcriptPath,
        });
        break;
      }

      const childLastMsg = parsed.lastMessageAt.get(childRecord.conversationId.toLowerCase());
      const childNode = buildAgentNode(
        childRecord.conversationId,
        depth + 1,
        options,
        registry,
        visited,
        index,
        globalWarnings,
        state,
        parentLineage,
        {
          parentConversationId: conversationId,
          childRecord,
          parentDefinedTypes: parsed.definedTypes,
          ...(childLastMsg !== undefined ? { parentLastMessageAt: childLastMsg } : {}),
        },
      );
      children.push(childNode);
    }
  }

  const kind: AgentNodeKind = isRoot
    ? "orchestrator"
    : children.length > 0 || ORCHESTRATOR_NAME_REGEX.test(typeName)
      ? "sub-orchestrator"
      : "subagent";

  // Keep lineage entry kind exact if child recursion promoted node to sub-orchestrator
  const finalLineage: readonly ParentLineageEntry[] =
    kind === tentativeKind
      ? parentLineage
      : [...ancestors, { ...selfLineageEntry, kind }];

  const status: AgentStatus = isRoot
    ? parsed.exists
      ? "active"
      : "unknown"
    : meta.childRecord.killProof !== undefined
      ? "killed"
      : parsed.exists
        ? "active"
        : "unknown";

  const { liveStatus, statusSource } = deriveLiveStatus(
    status,
    parsed.exists,
    parsed.mtimeMs,
    options.nowMs,
    options.runningThresholdMs,
  );

  const omaProof: OmaAgentTypeProof = isRoot
    ? { typeName, status: "custom-defined" }
    : resolveOmaProof(typeName, registry, meta.parentDefinedTypes);

  const createdAt = isRoot ? parsed.createdAt : (meta.childRecord.createdAt ?? parsed.createdAt);
  const lastSeenAt = isRoot
    ? parsed.lastSeenAt
    : pickLaterTimestamp(parsed.lastSeenAt, meta.parentLastMessageAt);

  const workspaceUris = isRoot ? [] : meta.childRecord.workspaceUris;

  const proof: MetadataProofPacket = {
    conversationId,
    parentLineage: finalLineage,
    kind,
    status,
    liveStatus,
    statusSource,
    typeName,
    ...(role !== undefined ? { role } : {}),
    workspaceUris,
    transcriptPath: parsed.transcriptPath,
    transcriptUri: parsed.transcriptUri,
    ...(parsed.mtimeIso !== undefined ? { transcriptMtime: parsed.mtimeIso } : {}),
    lineCount: parsed.lineCount,
    depth,
    omaProof,
    warnings: parsed.warnings,
    ...(!isRoot
      ? {
          parentConversationId: meta.parentConversationId,
          invocationProof: meta.childRecord.invocationProof,
          ...(meta.childRecord.requestedModel !== undefined ? { requestedModel: meta.childRecord.requestedModel } : {}),
          ...(meta.childRecord.parentModel !== undefined ? { parentModel: meta.childRecord.parentModel } : {}),
          ...(meta.childRecord.killProof !== undefined ? { killProof: meta.childRecord.killProof } : {}),
        }
      : {}),
    ...(parsed.resolvedModel !== undefined ? { resolvedModel: parsed.resolvedModel } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
  };

  const node: AgentNode = {
    conversationId,
    parentLineage: finalLineage,
    kind,
    status,
    liveStatus,
    statusSource,
    typeName,
    ...(role !== undefined ? { role } : {}),
    workspaceUris,
    omaProof,
    proof,
    children,
    ...(!isRoot
      ? {
          parentConversationId: meta.parentConversationId,
          ...(meta.childRecord.requestedModel !== undefined ? { requestedModel: meta.childRecord.requestedModel } : {}),
        }
      : {}),
    ...(parsed.resolvedModel !== undefined ? { resolvedModel: parsed.resolvedModel } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
  };

  index.set(conversationId, node);
  return node;
}

function computeStats(root: AgentNode, maxDepthReached: number, truncatedByLimits: boolean): SessionTreeStats {
  let nodeCount = 0;
  let orchestratorCount = 0;
  let subOrchestratorCount = 0;
  let subagentCount = 0;
  let runningCount = 0;
  let idleCount = 0;
  let killedCount = 0;

  const visit = (node: AgentNode): void => {
    nodeCount++;
    if (node.kind === "orchestrator") orchestratorCount++;
    else if (node.kind === "sub-orchestrator") subOrchestratorCount++;
    else subagentCount++;

    if (node.liveStatus === "running") runningCount++;
    else if (node.liveStatus === "killed") killedCount++;
    else idleCount++;

    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);

  return {
    nodeCount,
    orchestratorCount,
    subOrchestratorCount,
    subagentCount,
    runningCount,
    idleCount,
    killedCount,
    maxDepthReached,
    truncatedByLimits,
  };
}

export function verifyOmaCompliance(tree: SessionTreeResult): PolicyComplianceStatus {
  let totalNodes = 0;
  let ownedAgentCount = 0;
  let registeredOmaCount = 0;
  let workspaceRegisteredCount = 0;
  let pluginRegisteredCount = 0;
  let customDefinedCount = 0;
  let unregisteredCount = 0;
  const unregisteredNodes: ComplianceNodeRef[] = [];
  const customDefinedNodes: ComplianceNodeRef[] = [];
  const warnings: string[] = [];

  const visit = (node: AgentNode, isRoot: boolean): void => {
    totalNodes++;
    if (!isRoot) {
      ownedAgentCount++;
      const ref: ComplianceNodeRef = {
        conversationId: node.conversationId,
        typeName: node.typeName,
        ...(node.role !== undefined ? { role: node.role } : {}),
      };

      switch (node.omaProof.status) {
        case "oma-registered":
          registeredOmaCount++;
          break;
        case "workspace-registered":
          workspaceRegisteredCount++;
          break;
        case "plugin-registered":
          pluginRegisteredCount++;
          break;
        case "custom-defined":
          customDefinedCount++;
          customDefinedNodes.push(ref);
          if (node.omaProof.definedAtLine === undefined) {
            warnings.push(
              `Custom-defined agent ${node.conversationId} (${node.typeName}) lacks define_subagent line proof`,
            );
          }
          break;
        case "unregistered":
          unregisteredCount++;
          unregisteredNodes.push(ref);
          warnings.push(`Unregistered agent type '${node.typeName}' invoked for ${node.conversationId}`);
          break;
      }
    }
    for (const child of node.children) {
      visit(child, false);
    }
  };

  visit(tree.root, true);

  return {
    compliant: unregisteredCount === 0,
    totalNodes,
    ownedAgentCount,
    registeredOmaCount,
    workspaceRegisteredCount,
    pluginRegisteredCount,
    customDefinedCount,
    unregisteredCount,
    unregisteredNodes,
    customDefinedNodes,
    warnings,
  };
}

export function loadSessionTree(sessionId: string, options: ProofReaderOptions = {}): SessionTreeResult {
  if (!isValidSessionId(sessionId)) {
    throw new SecurityError("INVALID_SESSION_ID", `Invalid session ID (expected UUID or OpenCode ses_...): ${String(sessionId)}`);
  }

  const normalized = normalizeOptions(options);
  const globalWarnings: ProofWarning[] = [];
  const isOpencodeSource = normalized.resolvedSource.source === "opencode";

  const registry = loadOmaRegistry({
    ...(normalized.omaAgentsRoot !== undefined ? { omaAgentsRoot: normalized.omaAgentsRoot } : {}),
    ...(isOpencodeSource &&
    normalized.omaAgentsRoot === undefined &&
    normalized.workspaceAgentsRoot === undefined &&
    normalized.allowedRoots === undefined
      ? { opencodeAgentsRoot: getDefaultOpencodeAgentsRoot() }
      : {}),
    ...(normalized.workspaceAgentsRoot !== undefined ? { workspaceAgentsRoot: normalized.workspaceAgentsRoot } : {}),
    ...(normalized.workspacePluginsRoot !== undefined ? { workspacePluginsRoot: normalized.workspacePluginsRoot } : {}),
    ...(normalized.allowedRoots !== undefined ? { allowedRoots: normalized.allowedRoots } : {}),
    onWarning: (w) => globalWarnings.push(w),
  });

  let treeSessionId = sessionId;
  let root: AgentNode;
  let index: Map<string, AgentNode>;
  let stats: SessionTreeStats;

  if (isOpencodeSource) {
    const built = buildOpencodeTree(
      sessionId,
      normalized.resolvedSource.opencodeDbPath ?? "",
      {
        maxDepth: normalized.maxDepth,
        maxNodes: normalized.maxNodes,
        maxExcerptChars: normalized.maxExcerptChars,
        runningThresholdMs: normalized.runningThresholdMs,
        nowMs: normalized.nowMs,
      },
      registry,
      globalWarnings,
    );
    treeSessionId = built.sessionId;
    root = built.root;
    index = built.index;
    stats = built.stats;
  } else {
    const visited = new Set<string>();
    const state = { nodeCount: 0, maxDepthReached: 0, truncatedByLimits: false };
    index = new Map<string, AgentNode>();
    root = buildAgentNode(sessionId, 0, normalized, registry, visited, index, globalWarnings, state, []);
    stats = computeStats(root, state.maxDepthReached, state.truncatedByLimits);
  }

  const teams = loadTeamSummaries(normalized, globalWarnings);

  const partialResult: SessionTreeResult = {
    sessionId: treeSessionId,
    root,
    index,
    teams,
    warnings: globalWarnings,
    stats,
    compliance: {
      compliant: true,
      totalNodes: 0,
      ownedAgentCount: 0,
      registeredOmaCount: 0,
      workspaceRegisteredCount: 0,
      pluginRegisteredCount: 0,
      customDefinedCount: 0,
      unregisteredCount: 0,
      unregisteredNodes: [],
      customDefinedNodes: [],
      warnings: [],
    },
    registrySize: registry.size,
    loadedAt: new Date(normalized.nowMs).toISOString(),
  };

  return {
    ...partialResult,
    compliance: verifyOmaCompliance(partialResult),
  };
}

export function getAgentProof(
  source: SessionTreeResult | string,
  conversationId: string,
  options?: ProofReaderOptions,
): MetadataProofPacket | null {
  if (!isValidSessionId(conversationId)) {
    return null;
  }
  const tree = typeof source === "string" ? loadSessionTree(source, options) : source;
  return tree.index.get(conversationId)?.proof ?? null;
}

export function getParentLineage(
  tree: SessionTreeResult,
  conversationId: string,
): readonly ParentLineageEntry[] {
  return tree.index.get(conversationId)?.parentLineage ?? [];
}

function quickProbeChildIds(canonicalTranscript: string, conversationId: string, maxFileBytes: number, maxLineBytes: number): Set<string> {
  const childIds = new Set<string>();
  const warnings: ProofWarning[] = [];
  streamTranscriptLines(canonicalTranscript, conversationId, maxFileBytes, maxLineBytes, warnings, ({ bytes }) => {
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (!buf.includes(CREATED_SUBAGENT_MARKER)) {
      return;
    }
    const lineText = buf.toString("utf8");
    try {
      const row = safeJsonParse<RawTranscriptRow>(lineText);
      const contentText =
        typeof row.content === "string" ? row.content : typeof row.text === "string" ? row.text : "";
      if (row.type !== "GENERIC" || !CREATED_SUBAGENT_LINE_REGEX.test(contentText)) {
        return;
      }
      const markerMatch = CREATED_SUBAGENT_LINE_REGEX.exec(contentText);
      const markerSlice = markerMatch ? contentText.slice(markerMatch.index) : contentText;
      const jsonSlice = extractJsonObjectAfterMarker(markerSlice, CREATED_SUBAGENT_MARKER);
      if (jsonSlice === null) {
        return;
      }
      const payload = safeJsonParse<{ conversationId?: unknown }>(jsonSlice);
      if (isValidUuid(payload.conversationId)) {
        childIds.add(payload.conversationId);
      }
    } catch {
      // Ignore malformed lines during lightweight session index probe.
    }
  });
  return childIds;
}

export function listAvailableSessions(options: ProofReaderOptions = {}): SessionSummary[] {
  const normalized = normalizeOptions(options);
  if (normalized.resolvedSource.source === "opencode") {
    return listOpencodeSessions({
      opencodeDbPath: normalized.resolvedSource.opencodeDbPath,
      maxSessions: normalized.maxSessions,
      nowMs: normalized.nowMs,
      runningThresholdMs: normalized.runningThresholdMs,
    });
  }
  if (!fs.existsSync(normalized.brainRoot)) {
    return [];
  }

  let canonicalBrainRoot: string;
  try {
    canonicalBrainRoot = assertContainedPath(normalized.brainRoot, normalized.brainAllowedRoots);
  } catch {
    return [];
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(canonicalBrainRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const rawSessions: Array<{
    sessionId: string;
    transcriptPath: string;
    transcriptUri: string;
    sizeBytes: number;
    mtimeMs: number;
    modifiedAt: string;
  }> = [];

  const allowedBrainRoots = [canonicalBrainRoot];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidUuid(entry.name)) {
      continue;
    }
    const candidateTranscript = buildTranscriptPath(canonicalBrainRoot, entry.name);
    let canonicalTranscript: string;
    try {
      canonicalTranscript = assertContainedPath(candidateTranscript, allowedBrainRoots);
    } catch {
      continue;
    }
    try {
      const stat = fs.statSync(canonicalTranscript);
      if (!stat.isFile()) {
        continue;
      }
      rawSessions.push({
        sessionId: entry.name,
        transcriptPath: canonicalTranscript,
        transcriptUri: toFileUri(canonicalTranscript),
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        modifiedAt: stat.mtime.toISOString(),
      });
    } catch {
      continue;
    }
  }

  rawSessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const limited = rawSessions.slice(0, normalized.maxSessions);

  // Probe the most recent sessions (bounded by total bytes) to accurately detect parent/child relationships
  const childCountBySession = new Map<string, number>();
  const knownChildIds = new Set<string>();
  const probeCount = Math.min(limited.length, MAX_PROBE_SESSIONS);
  let probedBytes = 0;
  for (let i = 0; i < probeCount; i++) {
    const s = limited[i]!;
    if (probedBytes >= MAX_TOTAL_PROBE_BYTES) {
      break;
    }
    if (s.sizeBytes > normalized.maxFileBytes || probedBytes + s.sizeBytes > MAX_TOTAL_PROBE_BYTES) {
      continue;
    }
    probedBytes += s.sizeBytes;
    const childIds = quickProbeChildIds(s.transcriptPath, s.sessionId, normalized.maxFileBytes, normalized.maxLineBytes);
    childCountBySession.set(s.sessionId, childIds.size);
    for (const cid of childIds) {
      knownChildIds.add(cid.toLowerCase());
    }
  }

  const enriched: SessionSummary[] = limited.map((s) => {
    const childCount = childCountBySession.get(s.sessionId) ?? 0;
    const isRunning = normalized.nowMs - s.mtimeMs <= normalized.runningThresholdMs;
    return {
      sessionId: s.sessionId,
      transcriptPath: s.transcriptPath,
      transcriptUri: s.transcriptUri,
      sizeBytes: s.sizeBytes,
      modifiedAt: s.modifiedAt,
      hasChildren: childCount > 0,
      childCount,
      isLikelySubagent: knownChildIds.has(s.sessionId.toLowerCase()),
      liveStatus: isRunning ? "running" : "idle",
    };
  });

  // Top-level orchestrators first, then most recently modified
  enriched.sort((a, b) => {
    if (a.isLikelySubagent !== b.isLikelySubagent) {
      return a.isLikelySubagent ? 1 : -1;
    }
    return Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt);
  });

  return enriched;
}

export interface CompactAgentNode {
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
  readonly createdAt?: string;
  readonly lastSeenAt?: string;
  readonly transcriptUri: string;
  readonly lineCount: number;
  readonly omaProof: {
    readonly typeName: string;
    readonly status: OmaAgentTypeProof["status"];
    readonly definitionHash?: string;
    readonly definitionUri?: string;
    readonly definedAtLine?: number;
  };
  readonly hasKillProof: boolean;
  readonly hasInvocationProof: boolean;
  readonly warningCount: number;
  readonly warningCodes: readonly string[];
  readonly excerptPreview?: string;
  readonly children: CompactAgentNode[];
}

const MAX_COMPACT_LABEL_CHARS = 240;

function capCompactLabel(value: string): string {
  return value.length <= MAX_COMPACT_LABEL_CHARS ? value : `${value.slice(0, MAX_COMPACT_LABEL_CHARS - 1)}…`;
}

export function serializeCompactNode(node: AgentNode, maxPreviewChars = 240): CompactAgentNode {
  const rawPreview = node.proof.invocationProof?.rawExcerptRedacted;
  const excerptPreview =
    rawPreview !== undefined && maxPreviewChars > 0
      ? rawPreview.length <= maxPreviewChars
        ? rawPreview
        : `${rawPreview.slice(0, Math.max(0, maxPreviewChars - 1))}…`
      : undefined;

  return {
    conversationId: node.conversationId,
    ...(node.parentConversationId !== undefined ? { parentConversationId: node.parentConversationId } : {}),
    parentLineage: node.parentLineage.map((entry) => ({
      ...entry,
      typeName: capCompactLabel(entry.typeName),
      ...(entry.role !== undefined ? { role: capCompactLabel(entry.role) } : {}),
    })),
    kind: node.kind,
    status: node.status,
    liveStatus: node.liveStatus,
    statusSource: node.statusSource,
    typeName: capCompactLabel(node.typeName),
    ...(node.role !== undefined ? { role: capCompactLabel(node.role) } : {}),
    ...(node.requestedModel !== undefined ? { requestedModel: node.requestedModel } : {}),
    ...(node.resolvedModel !== undefined ? { resolvedModel: node.resolvedModel } : {}),
    ...(node.createdAt !== undefined ? { createdAt: node.createdAt } : {}),
    ...(node.lastSeenAt !== undefined ? { lastSeenAt: node.lastSeenAt } : {}),
    transcriptUri: node.proof.transcriptUri,
    lineCount: node.proof.lineCount,
    omaProof: {
      typeName: capCompactLabel(node.omaProof.typeName),
      status: node.omaProof.status,
      ...(node.omaProof.definitionHash !== undefined ? { definitionHash: node.omaProof.definitionHash } : {}),
      ...(node.omaProof.definitionUri !== undefined ? { definitionUri: node.omaProof.definitionUri } : {}),
      ...(node.omaProof.definedAtLine !== undefined ? { definedAtLine: node.omaProof.definedAtLine } : {}),
    },
    hasKillProof: node.proof.killProof !== undefined,
    hasInvocationProof: node.proof.invocationProof !== undefined,
    warningCount: node.proof.warnings.length,
    warningCodes: Array.from(new Set(node.proof.warnings.map((w) => w.code))),
    ...(excerptPreview !== undefined ? { excerptPreview } : {}),
    children: node.children.map((c) => serializeCompactNode(c, maxPreviewChars)),
  };
}

export function serializeSessionTree(tree: SessionTreeResult, maxPreviewChars = 240) {
  return {
    sessionId: tree.sessionId,
    root: serializeCompactNode(tree.root, maxPreviewChars),
    teams: tree.teams,
    stats: tree.stats,
    compliance: tree.compliance,
    warningCount: tree.warnings.length,
    warnings: tree.warnings.slice(0, 25),
    registrySize: tree.registrySize,
    loadedAt: tree.loadedAt,
  };
}
