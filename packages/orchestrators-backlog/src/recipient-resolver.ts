import type {
  AgentNode,
  DeliveryMode,
  LiveStatus,
  ParentLineageEntry,
  RecipientCandidate,
  RecipientResolution,
  SessionTreeResult,
} from "./types.ts";

const SPECIAL_GENERAL_TOKENS = new Set(["general", "general session", "session", "all", "root"]);
const KNOWN_COMMANDS = ["/oma-orchestration", "/reply-agent"];
const SPAWN_NEW_PREFIX = /^spawn-new\s*:\s*(.*)$/i;
const HEX_PREFIX_REGEX = /^[0-9a-f]{6,}$/i;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/g;
const MAX_NEW_ROLE_CHARS = 120;

export interface ParsedTargetInput {
  readonly command?: string;
  readonly token?: string;
  readonly delimiter?: "[]" | "{}";
  readonly body: string;
  readonly isBareTokenLookup: boolean;
  readonly warnings: readonly string[];
}

function unescapeToken(raw: string): string {
  return raw.replace(/\\([[\]{}\\])/g, "$1").trim();
}

function sanitizeRole(raw: string): string {
  return raw.replace(CONTROL_CHAR_REGEX, "").trim().slice(0, MAX_NEW_ROLE_CHARS) || "Sub-Orchestrator";
}

function parseLeadingBracket(
  text: string,
):
  | { readonly token: string; readonly delimiter: "[]" | "{}"; readonly body: string }
  | { readonly unclosed: true; readonly delimiter: "[]" | "{}" }
  | null {
  const first = text[0];
  if (first !== "[" && first !== "{") {
    return null;
  }
  const open = first;
  const close = first === "[" ? "]" : "}";
  const delimiter: "[]" | "{}" = first === "[" ? "[]" : "{}";

  let depth = 0;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) {
        const inner = unescapeToken(text.slice(1, i));
        const body = text.slice(i + 1).trim();
        return { token: inner, delimiter, body };
      }
    }
  }
  return { unclosed: true, delimiter };
}

export function parseTargetInput(rawInput: string): ParsedTargetInput {
  const trimmed = rawInput.trim();
  const warnings: string[] = [];

  if (!trimmed) {
    return { body: "", isBareTokenLookup: false, warnings };
  }

  let command: string | undefined;
  let remainder = trimmed;

  for (const cmd of KNOWN_COMMANDS) {
    const remLower = remainder.toLowerCase();
    if (
      remLower === cmd ||
      (remLower.startsWith(cmd) && /^[\s\r\n]/.test(remainder.slice(cmd.length, cmd.length + 1)))
    ) {
      command = cmd;
      remainder = remainder.slice(cmd.length).replace(/^[\t \r\n]+/, "");
      break;
    }
  }

  const bracket = parseLeadingBracket(remainder);
  if (bracket !== null) {
    if ("unclosed" in bracket) {
      warnings.push(
        `Unclosed ${bracket.delimiter[0]} recipient delimiter detected; treating message as general session with no target binding.`,
      );
      return {
        ...(command !== undefined ? { command } : {}),
        body: remainder,
        isBareTokenLookup: false,
        warnings,
      };
    }
    if (!bracket.token) {
      warnings.push("Empty recipient bracket token; treating message as general session.");
      return {
        ...(command !== undefined ? { command } : {}),
        body: bracket.body,
        isBareTokenLookup: false,
        warnings,
      };
    }
    return {
      ...(command !== undefined ? { command } : {}),
      token: bracket.token,
      delimiter: bracket.delimiter,
      body: bracket.body,
      isBareTokenLookup: false,
      warnings,
    };
  }

  // Only treat unbracketed single-token (no whitespace/newlines) input as bare token lookup.
  // Plain unbracketed prose <= 128 chars resolves cleanly to "general" instead of "not_found".
  if (command === undefined && !/[\s\r\n]/.test(remainder) && remainder.length <= 128) {
    return {
      token: remainder,
      body: "",
      isBareTokenLookup: true,
      warnings,
    };
  }

  return {
    ...(command !== undefined ? { command } : {}),
    body: remainder,
    isBareTokenLookup: false,
    warnings,
  };
}

function liveStatusRank(status: LiveStatus): number {
  switch (status) {
    case "running":
      return 0;
    case "idle":
      return 1;
    case "killed":
      return 2;
  }
}

export function nodeToCandidate(node: AgentNode, tree: SessionTreeResult): RecipientCandidate {
  const parent = node.parentConversationId ? tree.index.get(node.parentConversationId) : undefined;
  return {
    conversationId: node.conversationId,
    shortId: node.conversationId.slice(0, 8),
    ...(node.parentConversationId !== undefined ? { parentConversationId: node.parentConversationId } : {}),
    ...(parent ? { parentRole: parent.role ?? parent.typeName } : {}),
    parentLineage: node.parentLineage,
    kind: node.kind,
    typeName: node.typeName,
    role: node.role ?? (node.kind === "orchestrator" ? "Root Orchestrator" : node.typeName),
    omaStatus: node.omaProof.status,
    status: node.status,
    liveStatus: node.liveStatus,
    childCount: node.children.length,
  };
}

function sortCandidatesActiveFirst(candidates: RecipientCandidate[]): RecipientCandidate[] {
  return [...candidates].sort((a, b) => {
    const rankDiff = liveStatusRank(a.liveStatus) - liveStatusRank(b.liveStatus);
    if (rankDiff !== 0) return rankDiff;
    const roleCmp = a.role.localeCompare(b.role);
    if (roleCmp !== 0) return roleCmp;
    return a.conversationId.localeCompare(b.conversationId);
  });
}

function formatLineage(lineage: readonly ParentLineageEntry[]): string {
  return lineage.map((entry) => `${entry.role ?? entry.typeName} (${entry.conversationId.slice(0, 8)})`).join(" -> ");
}

function findNodeIgnoreCase(tree: SessionTreeResult, id?: string): AgentNode | undefined {
  if (!id) return undefined;
  const target = id.toLowerCase();
  for (const [key, node] of tree.index.entries()) {
    if (key.toLowerCase() === target) {
      return node;
    }
  }
  return undefined;
}

function collectDeadIntermediateWarnings(
  intermediateEntries: readonly ParentLineageEntry[],
  match: RecipientCandidate,
  tree: SessionTreeResult,
  excludeLower: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>();
  const warnings: string[] = [];
  for (const entry of intermediateEntries) {
    const idLower = entry.conversationId.toLowerCase();
    if (excludeLower.has(idLower) || seen.has(idLower)) continue;
    seen.add(idLower);
    const node = findNodeIgnoreCase(tree, entry.conversationId);
    if (node?.liveStatus === "killed") {
      warnings.push(
        `Dead intermediate relay node '${node.role ?? node.typeName}' (${node.conversationId.slice(0, 8)}) is killed; relay path to '${match.role}' (${match.shortId}) may dead-letter.`,
      );
    }
  }
  return warnings;
}

function computeDelivery(
  match: RecipientCandidate,
  tree: SessionTreeResult,
  body: string,
  callerConversationId?: string,
): {
  readonly deliveryMode: DeliveryMode;
  readonly relayParentConversationId?: string;
  readonly relayHopConversationId?: string;
  readonly lcaConversationId?: string;
  readonly routingInstruction: string;
  readonly warnings: string[];
} {
  const warnings: string[] = [];
  const callerLower = callerConversationId?.toLowerCase();
  const matchLower = match.conversationId.toLowerCase();
  const callerNode = findNodeIgnoreCase(tree, callerConversationId);
  const isRootTarget = match.kind === "orchestrator" && matchLower === tree.root.conversationId.toLowerCase();

  // Guard self-targeting so callers do not send_message to themselves
  if (callerLower && callerLower === matchLower) {
    warnings.push(`Target '${match.role}' (${match.shortId}) matches callerConversationId (self-target).`);
    return {
      deliveryMode: "general_session",
      routingInstruction: `Target matches caller (${match.conversationId}). Handle message directly without calling send_message to yourself.`,
      warnings,
    };
  }

  // Bidirectional direct parent <-> child `send_message`
  if (callerLower && match.parentConversationId?.toLowerCase() === callerLower) {
    return {
      deliveryMode: "send_message",
      routingInstruction: `Call send_message(Recipient="${match.conversationId}", Message=${JSON.stringify(body)}).`,
      warnings,
    };
  }
  if (callerNode && callerNode.parentConversationId?.toLowerCase() === matchLower) {
    return {
      deliveryMode: "send_message",
      routingInstruction: `Call send_message(Recipient="${match.conversationId}", Message=${JSON.stringify(body)}).`,
      warnings,
    };
  }

  // Root target with no caller or unknown caller -> handle directly in root session
  if (isRootTarget && !callerNode) {
    return {
      deliveryMode: "general_session",
      routingInstruction: `Target is the Root Orchestrator (${match.conversationId}). Handle message directly in the root session.`,
      warnings,
    };
  }

  const lineageText = formatLineage(match.parentLineage);
  const buildRelayMsg = (note: string): string =>
    [
      `[TARGETED RELAY] Please forward strictly to exact target below (do not broadcast):`,
      `- Target Role: ${match.role}`,
      `- Target Type: ${match.typeName}`,
      `- Target conversationId: ${match.conversationId}`,
      `- Lineage: ${lineageText}${note}`,
      ``,
      body,
    ].join("\n");

  // Case A: Target is an ancestor of caller (depth gap >= 2) -> escalate 1 hop up to caller's parent
  if (callerNode) {
    const matchIdxInCaller = callerNode.parentLineage.findIndex(
      (entry) => entry.conversationId.toLowerCase() === matchLower,
    );
    if (matchIdxInCaller !== -1 && matchIdxInCaller < callerNode.parentLineage.length - 2 && callerNode.parentConversationId) {
      const hopId = callerNode.parentConversationId;
      const note = ` (ancestor escalation via parent ${hopId.slice(0, 8)})`;
      const exclude = new Set([callerLower!, matchLower]);
      warnings.push(
        ...collectDeadIntermediateWarnings(
          callerNode.parentLineage.slice(matchIdxInCaller + 1, callerNode.parentLineage.length - 1),
          match,
          tree,
          exclude,
        ),
      );
      const relayMsg = buildRelayMsg(note);
      return {
        deliveryMode: "parent_relay",
        relayParentConversationId: hopId,
        relayHopConversationId: hopId,
        lcaConversationId: match.conversationId,
        routingInstruction: `Call send_message(Recipient="${hopId}", Message=${JSON.stringify(relayMsg)}) to escalate 1 hop upward toward ancestor ${match.conversationId}.`,
        warnings,
      };
    }

    // Case B: Caller is an ancestor of target (depth gap >= 2) -> step 1 hop down along target lineage
    const callerIdxInMatch = match.parentLineage.findIndex(
      (entry) => entry.conversationId.toLowerCase() === callerLower,
    );
    if (callerIdxInMatch !== -1 && callerIdxInMatch < match.parentLineage.length - 2 && match.parentConversationId) {
      const nextHopId = match.parentLineage[callerIdxInMatch + 1]!.conversationId;
      const exclude = new Set([callerLower!, matchLower]);
      warnings.push(
        ...collectDeadIntermediateWarnings(
          match.parentLineage.slice(callerIdxInMatch + 1, match.parentLineage.length - 1),
          match,
          tree,
          exclude,
        ),
      );
      const relayMsg = buildRelayMsg("");
      return {
        deliveryMode: "parent_relay",
        relayParentConversationId: match.parentConversationId,
        relayHopConversationId: nextHopId,
        lcaConversationId: callerNode.conversationId,
        routingInstruction: `Call send_message(Recipient="${nextHopId}", Message=${JSON.stringify(relayMsg)}) so next-hop relays via parent ${match.parentConversationId} to ${match.conversationId}.`,
        warnings,
      };
    }

    // Case C: Cross-branch (direct siblings, nephew -> uncle, deep cousins Leaf A -> Leaf B / Leaf A -> QA2)
    if (match.parentConversationId && callerNode.parentConversationId) {
      let lca: ParentLineageEntry | undefined;
      let lcaIdx = -1;
      const minLen = Math.min(callerNode.parentLineage.length, match.parentLineage.length);
      for (let i = 0; i < minLen; i++) {
        if (
          callerNode.parentLineage[i]!.conversationId.toLowerCase() ===
          match.parentLineage[i]!.conversationId.toLowerCase()
        ) {
          lca = match.parentLineage[i];
          lcaIdx = i;
        } else {
          break;
        }
      }
      if (lca) {
        const lcaLower = lca.conversationId.toLowerCase();
        const lcaLabel = `${lca.role ?? lca.typeName} (${lca.conversationId.slice(0, 8)})`;
        const callerIsDirectChildOfLca = callerNode.parentConversationId.toLowerCase() === lcaLower;
        // Never skip intermediate parents on deep cousin / nephew routes — always 1 hop up!
        const hopId = callerIsDirectChildOfLca ? lca.conversationId : callerNode.parentConversationId;
        const isDirectSibling =
          callerIsDirectChildOfLca && match.parentConversationId.toLowerCase() === lcaLower;
        const note = isDirectSibling
          ? ` (direct sibling relay via ${lcaLabel})`
          : ` (cross-branch LCA: ${lcaLabel})`;
        warnings.push(
          isDirectSibling
            ? `Target '${match.role}' (${match.shortId}) is a direct sibling; relay via shared parent ${lcaLabel}.`
            : `Target '${match.role}' (${match.shortId}) is on a different branch; hop upward to ${hopId.slice(0, 8)} toward LCA ${lcaLabel} and parent ${match.parentConversationId.slice(0, 8)}.`,
        );
        const exclude = new Set([callerLower!, matchLower]);
        const intermediateLegs: ParentLineageEntry[] = [
          ...callerNode.parentLineage.slice(lcaIdx + 1, callerNode.parentLineage.length - 1),
          lca,
          ...match.parentLineage.slice(lcaIdx + 1, match.parentLineage.length - 1),
        ];
        warnings.push(...collectDeadIntermediateWarnings(intermediateLegs, match, tree, exclude));
        const relayMsg = buildRelayMsg(note);
        return {
          deliveryMode: "parent_relay",
          relayParentConversationId: match.parentConversationId,
          relayHopConversationId: hopId,
          lcaConversationId: lca.conversationId,
          routingInstruction:
            hopId.toLowerCase() !== match.parentConversationId.toLowerCase()
              ? `Call send_message(Recipient="${hopId}", Message=${JSON.stringify(relayMsg)}) so relay routes via${note} and parent ${match.parentConversationId} to ${match.conversationId}.`
              : `Call send_message(Recipient="${hopId}", Message=${JSON.stringify(relayMsg)}) so shared parent relays directly to ${match.conversationId}.`,
          warnings,
        };
      }
    }
  }

  // Fallback when caller is absent or not present in active tree
  if (match.parentConversationId) {
    if (callerLower && !callerNode) {
      warnings.push(
        `Caller '${callerConversationId}' was not found in the active session tree; defaulting relay hop to target parent ${match.parentConversationId.slice(0, 8)}.`,
      );
    }
    if (match.parentLineage.length > 1) {
      warnings.push(
        ...collectDeadIntermediateWarnings(
          match.parentLineage.slice(0, -1),
          match,
          tree,
          new Set([matchLower]),
        ),
      );
    }
    const relayMsg = buildRelayMsg("");
    return {
      deliveryMode: "parent_relay",
      relayParentConversationId: match.parentConversationId,
      relayHopConversationId: match.parentConversationId,
      routingInstruction: `Call send_message(Recipient="${match.parentConversationId}", Message=${JSON.stringify(relayMsg)}) so parent relays directly to ${match.conversationId}.`,
      warnings,
    };
  }

  return {
    deliveryMode: "general_session",
    routingInstruction: `Handle message in session ${tree.sessionId} for target ${match.role} (${match.conversationId}).`,
    warnings,
  };
}

export function resolveRecipient(
  rawInput: string,
  tree: SessionTreeResult,
  callerConversationId?: string,
): RecipientResolution {
  const parsed = parseTargetInput(rawInput);
  const warnings = [...parsed.warnings];

  const allCandidates = sortCandidatesActiveFirst(
    Array.from(tree.index.values()).map((node) => nodeToCandidate(node, tree)),
  );

  // No token provided -> general session
  if (!parsed.token) {
    return {
      ok: true,
      status: "general",
      rawInput,
      ...(parsed.command !== undefined ? { command: parsed.command } : {}),
      body: parsed.body,
      candidates: [],
      parentLineage: tree.root.parentLineage,
      deliveryMode: "general_session",
      routingInstruction: "No specific recipient bracket provided; handle message in the general session.",
      warnings,
    };
  }

  const token = parsed.token;
  const tokenLower = token.toLowerCase();

  // Check special spawn-new syntax: [spawn-new: <Role>] or {spawn-new: <Role>}
  const spawnMatch = SPAWN_NEW_PREFIX.exec(token);
  if (spawnMatch) {
    const newRole = sanitizeRole(spawnMatch[1] ?? "");
    return {
      ok: true,
      status: "resolved",
      rawInput,
      ...(parsed.command !== undefined ? { command: parsed.command } : {}),
      token,
      ...(parsed.delimiter !== undefined ? { delimiter: parsed.delimiter } : {}),
      body: parsed.body,
      candidates: [],
      parentLineage: tree.root.parentLineage,
      deliveryMode: "spawn_new_sub_orchestrator",
      newOrchestratorRole: newRole,
      routingInstruction: `Invoke a fresh nested sub-orchestrator via invoke_subagent(Role=${JSON.stringify(newRole)}, Prompt=${JSON.stringify(parsed.body)}).`,
      warnings,
    };
  }

  // 1. Special general tokens
  if (SPECIAL_GENERAL_TOKENS.has(tokenLower)) {
    return {
      ok: true,
      status: "general",
      rawInput,
      ...(parsed.command !== undefined ? { command: parsed.command } : {}),
      token,
      ...(parsed.delimiter !== undefined ? { delimiter: parsed.delimiter } : {}),
      body: parsed.body,
      candidates: [],
      parentLineage: tree.root.parentLineage,
      deliveryMode: "general_session",
      routingInstruction: `Explicit general token '${token}'; handle message in the general root session (${tree.sessionId}).`,
      warnings,
    };
  }

  // 2. Exact conversationId match
  const exactId = allCandidates.filter((c) => c.conversationId.toLowerCase() === tokenLower);
  if (exactId.length === 1) {
    return finalizeResolved(exactId[0]!, rawInput, parsed, tree, callerConversationId, warnings);
  }

  // 3. Unique short hex ID prefix (>= 6 chars)
  if (HEX_PREFIX_REGEX.test(token)) {
    const prefixMatches = allCandidates.filter((c) => c.conversationId.toLowerCase().startsWith(tokenLower));
    if (prefixMatches.length === 1) {
      return finalizeResolved(prefixMatches[0]!, rawInput, parsed, tree, callerConversationId, warnings);
    }
    if (prefixMatches.length > 1) {
      return buildAmbiguous(token, rawInput, parsed, prefixMatches, warnings);
    }
  }

  // Helper: prefer a single live (non-killed) match over killed siblings
  const resolvePoolWithLivePreference = (pool: RecipientCandidate[]): RecipientResolution => {
    if (pool.length === 1) {
      return finalizeResolved(pool[0]!, rawInput, parsed, tree, callerConversationId, warnings);
    }
    const live = pool.filter((c) => c.liveStatus !== "killed");
    if (live.length === 1) {
      const killedCount = pool.length - live.length;
      warnings.push(
        `Matched live agent '${live[0]!.role}' (${live[0]!.shortId}); skipped ${killedCount} killed sibling(s) matching '${token}'.`,
      );
      return finalizeResolved(live[0]!, rawInput, parsed, tree, callerConversationId, warnings);
    }
    return buildAmbiguous(token, rawInput, parsed, live.length > 0 ? live : pool, warnings);
  };

  // 4. Exact role match (case-insensitive, preferring single live node over killed siblings)
  const exactRole = allCandidates.filter((c) => c.role.toLowerCase() === tokenLower);
  if (exactRole.length > 0) {
    return resolvePoolWithLivePreference(exactRole);
  }

  // 5. Exact typeName match (preferring single live node over killed siblings)
  const exactType = allCandidates.filter((c) => c.typeName.toLowerCase() === tokenLower);
  if (exactType.length > 0) {
    return resolvePoolWithLivePreference(exactType);
  }

  // 6. Case-insensitive substring match on role or typeName (preferring single live node over killed siblings)
  const substrAll = allCandidates.filter(
    (c) => c.role.toLowerCase().includes(tokenLower) || c.typeName.toLowerCase().includes(tokenLower),
  );
  if (substrAll.length > 0) {
    return resolvePoolWithLivePreference(substrAll);
  }

  // Bare unbracketed single-token non-match -> treat as general session prose (matching SKILL.md)
  if (parsed.isBareTokenLookup) {
    return {
      ok: true,
      status: "general",
      rawInput,
      body: rawInput.trim(),
      candidates: [],
      parentLineage: tree.root.parentLineage,
      deliveryMode: "general_session",
      routingInstruction: "No bracketed recipient provided; handle message in the general session.",
      warnings,
    };
  }

  return {
    ok: false,
    status: "not_found",
    rawInput,
    ...(parsed.command !== undefined ? { command: parsed.command } : {}),
    token,
    ...(parsed.delimiter !== undefined ? { delimiter: parsed.delimiter } : {}),
    body: parsed.body,
    candidates: allCandidates.slice(0, 12),
    parentLineage: [],
    deliveryMode: "general_session",
    routingInstruction: `No live orchestrator or subagent matched '${token}'. Do NOT misroute to the general session; verify the recipient token.`,
    warnings: [...warnings, `No matching recipient found for '${token}' in session ${tree.sessionId}.`],
  };
}

function finalizeResolved(
  match: RecipientCandidate,
  rawInput: string,
  parsed: ParsedTargetInput,
  tree: SessionTreeResult,
  callerConversationId: string | undefined,
  warnings: string[],
): RecipientResolution {
  const outWarnings = [...warnings];
  if (match.liveStatus === "killed") {
    outWarnings.push(`Warning: target '${match.role}' (${match.shortId}) has kill proof and is marked killed.`);
  }
  const delivery = computeDelivery(match, tree, parsed.body, callerConversationId);
  outWarnings.push(...delivery.warnings);
  return {
    ok: true,
    status: "resolved",
    rawInput,
    ...(parsed.command !== undefined ? { command: parsed.command } : {}),
    ...(parsed.token !== undefined ? { token: parsed.token } : {}),
    ...(parsed.delimiter !== undefined ? { delimiter: parsed.delimiter } : {}),
    body: parsed.body,
    match,
    candidates: [match],
    parentLineage: match.parentLineage,
    deliveryMode: delivery.deliveryMode,
    ...(delivery.relayParentConversationId !== undefined
      ? { relayParentConversationId: delivery.relayParentConversationId }
      : {}),
    ...(delivery.relayHopConversationId !== undefined
      ? { relayHopConversationId: delivery.relayHopConversationId }
      : {}),
    ...(delivery.lcaConversationId !== undefined ? { lcaConversationId: delivery.lcaConversationId } : {}),
    routingInstruction: delivery.routingInstruction,
    warnings: outWarnings,
  };
}

function buildAmbiguous(
  token: string,
  rawInput: string,
  parsed: ParsedTargetInput,
  candidates: RecipientCandidate[],
  warnings: string[],
): RecipientResolution {
  const sorted = sortCandidatesActiveFirst(candidates);
  const hint = sorted.map((c) => `${c.role} [${c.typeName}] (${c.shortId}, ${c.liveStatus})`).join("; ");
  return {
    ok: false,
    status: "ambiguous",
    rawInput,
    ...(parsed.command !== undefined ? { command: parsed.command } : {}),
    token,
    ...(parsed.delimiter !== undefined ? { delimiter: parsed.delimiter } : {}),
    body: parsed.body,
    candidates: sorted,
    parentLineage: [],
    deliveryMode: "general_session",
    routingInstruction: `Ambiguous recipient '${token}' matched ${sorted.length} agents: ${hint}. Ask the user to disambiguate by full role or short conversationId.`,
    warnings: [...warnings, `Recipient '${token}' is ambiguous (${sorted.length} matches).`],
  };
}
