/**
 * Self-contained tool-pair guard for the standalone OpenCode plugin bundle.
 * Mirrors `packages/core-model/src/tool-pair-guard.ts` so installed copies of the plugin
 * (which only contain `opencode/`) can repair orphaned tool_use/tool_result pairs.
 */
/**
 * Deterministic tool_use / tool_result pair guard (zero dependencies, zero LLM calls).
 *
 * Ported from oh-my-openagent-pi's `repairOrphanedToolResults`:
 *   - synthesizes deterministic cancelled/aborted `tool_result` placeholders for orphaned
 *     `tool_use` ids (breakpoint pause, timeout, fork, abort, incomplete NDJSON stream);
 *   - strips dangling `tool_result` blocks whose `tool_use` id does not exist;
 *   - strips duplicate `tool_result` blocks for the same `tool_use` id (first result wins);
 *   - is idempotent: running the repair on its own output is a no-op.
 *
 * Supports both Anthropic-style content-block transcripts
 * (`{ role: "assistant", content: [{ type: "tool_use", id, name, input }] }` +
 * `{ role: "tool" | "user", content: [{ type: "tool_result", tool_use_id, content }] }`)
 * and flat OpenAI-style tool messages (`{ role: "tool", tool_call_id, content }`).
 */

export const DEFAULT_TOOL_PAIR_CANCELLED_REASON = "cancelled";

export type GuardMessageRole = "assistant" | "user" | "tool" | "system" | (string & {});

export interface GuardToolUseBlock {
  type: "tool_use";
  id: string;
  name?: string;
  input?: unknown;
  [key: string]: unknown;
}

export interface GuardToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content?: string | GuardContentBlock[];
  is_error?: boolean;
  cancelled?: boolean;
  reason?: string;
  [key: string]: unknown;
}

export interface GuardTextBlock {
  type: "text";
  text?: string;
  [key: string]: unknown;
}

export type GuardContentBlock =
  | GuardToolUseBlock
  | GuardToolResultBlock
  | GuardTextBlock
  | { type: string; [key: string]: unknown };

export interface GuardMessage {
  role: GuardMessageRole;
  content?: string | GuardContentBlock[];
  /** Flat tool-result correlation id (OpenAI-style tool message). */
  tool_call_id?: string;
  tool_use_id?: string;
  [key: string]: unknown;
}

export interface ToolPairRepairOptions {
  /** Deterministic reason recorded on synthesized placeholders (e.g. "breakpoint_paused", "timeout", "aborted", "forked"). */
  reason?: string;
  /** Optional custom placeholder content builder. Must be deterministic. */
  placeholderContent?: (toolName: string | undefined, reason: string) => string;
}

export interface ToolPairRepairResult {
  /** Repaired copy of the input transcript (input is never mutated). */
  messages: GuardMessage[];
  /** True when any placeholder was synthesized or any dangling/duplicate result was stripped. */
  changed: boolean;
  /** Newly synthesized cancelled/aborted tool_result placeholders, in tool_use order. */
  synthesized: GuardToolResultBlock[];
  /** Number of dangling tool_result blocks/messages removed (no matching tool_use). */
  removedDangling: number;
  /** Number of duplicate tool_result blocks/messages removed (first result kept). */
  removedDuplicates: number;
  /** tool_use ids that were orphaned before repair. */
  orphanedToolUseIds: string[];
}

function isToolUseBlock(block: GuardContentBlock): block is GuardToolUseBlock {
  return Boolean(
    block &&
      typeof block === "object" &&
      block.type === "tool_use" &&
      typeof (block as { id?: unknown }).id === "string" &&
      (block as { id: string }).id.length > 0,
  );
}

function isToolResultBlock(block: GuardContentBlock): block is GuardToolResultBlock {
  return Boolean(
    block &&
      typeof block === "object" &&
      block.type === "tool_result" &&
      typeof (block as { tool_use_id?: unknown }).tool_use_id === "string",
  );
}

function flatToolResultId(message: GuardMessage): string | null {
  if (typeof message.tool_call_id === "string" && message.tool_call_id.length > 0) return message.tool_call_id;
  if (typeof message.tool_use_id === "string" && message.tool_use_id.length > 0) return message.tool_use_id;
  return null;
}

/** Deterministic cancelled/aborted placeholder content for a synthesized tool_result. */
export function cancelledToolResultContent(reason: string, toolName?: string): string {
  const safeReason = String(reason || DEFAULT_TOOL_PAIR_CANCELLED_REASON).trim() || DEFAULT_TOOL_PAIR_CANCELLED_REASON;
  return toolName
    ? `[tool_result cancelled: ${safeReason} (${toolName})]`
    : `[tool_result cancelled: ${safeReason}]`;
}

/** Build a deterministic cancelled/aborted `tool_result` block for one orphaned tool call. */
export function makeCancelledToolResult(
  toolUseId: string,
  toolName?: string,
  reason: string = DEFAULT_TOOL_PAIR_CANCELLED_REASON,
): GuardToolResultBlock {
  const safeReason = String(reason || DEFAULT_TOOL_PAIR_CANCELLED_REASON).trim() || DEFAULT_TOOL_PAIR_CANCELLED_REASON;
  return {
    type: "tool_result",
    tool_use_id: toolUseId,
    content: cancelledToolResultContent(safeReason, toolName),
    is_error: true,
    cancelled: true,
    reason: safeReason,
  };
}

function collectToolUses(messages: readonly GuardMessage[]): Map<string, { name?: string; assistantIndex: number }> {
  const uses = new Map<string, { name?: string; assistantIndex: number }>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (!isToolUseBlock(block)) continue;
      if (uses.has(block.id)) continue;
      uses.set(block.id, {
        ...(typeof block.name === "string" ? { name: block.name } : {}),
        assistantIndex: i,
      });
    }
  }
  return uses;
}

function isToolResultCarrier(message: GuardMessage): boolean {
  if (message.role === "assistant") return false;
  if (flatToolResultId(message)) return true;
  if (!Array.isArray(message.content)) return false;
  let hasResult = false;
  for (const block of message.content) {
    if (isToolUseBlock(block)) return false;
    if (isToolResultBlock(block)) hasResult = true;
  }
  return hasResult;
}

function collectResultIds(messages: readonly GuardMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (isToolResultBlock(block)) ids.add(block.tool_use_id);
      }
    } else {
      const flatId = flatToolResultId(message);
      if (flatId) ids.add(flatId);
    }
  }
  return ids;
}

/**
 * Repair orphaned tool_use / dangling tool_result pairs deterministically and idempotently.
 */
export function repairOrphanedToolResults(
  messages: readonly GuardMessage[],
  options: ToolPairRepairOptions | string = {},
): ToolPairRepairResult {
  const opts: ToolPairRepairOptions =
    typeof options === "string" ? { reason: options } : options && typeof options === "object" ? options : {};
  const reason = String(opts.reason ?? DEFAULT_TOOL_PAIR_CANCELLED_REASON).trim() || DEFAULT_TOOL_PAIR_CANCELLED_REASON;
  const placeholder = opts.placeholderContent ?? ((toolName: string | undefined, r: string) => cancelledToolResultContent(r, toolName));

  const uses = collectToolUses(messages);
  const resolvedIds = collectResultIds(messages);
  const orphanedUseIds = new Set<string>();
  for (const id of uses.keys()) {
    if (!resolvedIds.has(id)) orphanedUseIds.add(id);
  }

  const seenResults = new Set<string>();
  const synthesized: GuardToolResultBlock[] = [];
  const synthesizedByAssistantIndex = new Map<number, GuardToolResultBlock[]>();
  const out: GuardMessage[] = [];
  let removedDangling = 0;
  let removedDuplicates = 0;

  for (let i = 0; i < messages.length; i++) {
    const original = messages[i]!;
    const message: GuardMessage = { ...original };

    if (Array.isArray(original.content)) {
      let changedContent = false;
      const keptBlocks: GuardContentBlock[] = [];
      for (const block of original.content) {
        if (!isToolResultBlock(block)) {
          keptBlocks.push(block);
          continue;
        }
        const id = block.tool_use_id;
        if (!uses.has(id)) {
          removedDangling += 1;
          changedContent = true;
          continue;
        }
        if (seenResults.has(id)) {
          removedDuplicates += 1;
          changedContent = true;
          continue;
        }
        seenResults.add(id);
        keptBlocks.push(block);
      }
      if (changedContent) {
        if (keptBlocks.length === 0 && original.content.length > 0) continue;
        message.content = keptBlocks;
      }
      out.push(message);
    } else {
      const flatId = flatToolResultId(original);
      if (flatId) {
        if (!uses.has(flatId)) {
          removedDangling += 1;
          continue;
        }
        if (seenResults.has(flatId)) {
          removedDuplicates += 1;
          continue;
        }
        seenResults.add(flatId);
      }
      out.push(message);
    }

    if (Array.isArray(original.content)) {
      for (const block of original.content) {
        if (!isToolUseBlock(block)) continue;
        if (!orphanedUseIds.has(block.id)) continue;
        if (seenResults.has(block.id)) continue;
        const use = uses.get(block.id);
        const result: GuardToolResultBlock = {
          type: "tool_result",
          tool_use_id: block.id,
          content: placeholder(use?.name, reason),
          is_error: true,
          cancelled: true,
          reason,
        };
        seenResults.add(block.id);
        synthesized.push(result);
        const list = synthesizedByAssistantIndex.get(i) ?? [];
        list.push(result);
        synthesizedByAssistantIndex.set(i, list);
      }
    }
  }

  let repaired: GuardMessage[];
  if (synthesizedByAssistantIndex.size === 0) {
    repaired = out;
  } else {
    const insertAfter = new Map<number, GuardToolResultBlock[]>();
    for (const [assistantIndex, blocks] of synthesizedByAssistantIndex) {
      let target = assistantIndex;
      while (target + 1 < out.length && isToolResultCarrier(out[target + 1]!)) target += 1;
      const existing = insertAfter.get(target) ?? [];
      existing.push(...blocks);
      insertAfter.set(target, existing);
    }
    repaired = [];
    for (let i = 0; i < out.length; i++) {
      repaired.push(out[i]!);
      const pendingResults = insertAfter.get(i);
      if (pendingResults && pendingResults.length > 0) {
        repaired.push({
          role: "tool",
          content: pendingResults.map((block) => ({ ...block })),
        });
      }
    }
  }

  return {
    messages: repaired,
    changed: synthesized.length > 0 || removedDangling > 0 || removedDuplicates > 0,
    synthesized,
    removedDangling,
    removedDuplicates,
    orphanedToolUseIds: [...orphanedUseIds],
  };
}

/**
 * Convenience helper for a single in-flight tool call (timeout / abort / session end):
 * builds a minimal assistant tool_use transcript and returns the synthesized placeholder result.
 */
export function synthesizeCancelledToolResult(
  toolCallId: string,
  toolName?: string,
  reason: string = DEFAULT_TOOL_PAIR_CANCELLED_REASON,
  input?: unknown,
): GuardToolResultBlock {
  const repaired = repairOrphanedToolResults(
    [
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: toolCallId,
            ...(toolName ? { name: toolName } : {}),
            ...(input !== undefined ? { input } : {}),
          },
        ],
      },
    ],
    { reason },
  );
  return (
    repaired.synthesized[0] ??
    makeCancelledToolResult(toolCallId, toolName, reason)
  );
}
