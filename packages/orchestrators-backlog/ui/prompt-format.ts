export type PromptRecipient =
  | { mode: "general" }
  | {
      mode: "target";
      conversationId: string;
      role: string;
      typeName: string;
      syntaxToken: string;
    };

export function escapeBracketToken(raw: string): string {
  return raw.replace(/([[\]{}\\])/g, "\\$1");
}

function stripLeadingSpawnNewDirective(text: string): string {
  const withoutCmd = text.replace(/^\/(?:oma-orchestration|reply-agent)\s+/i, "");
  const open = withoutCmd[0];
  if (open !== "[" && open !== "{") {
    return text.trimStart();
  }
  const close = open === "[" ? "]" : "}";
  // Bracket-depth-aware scan respecting backslash escapes so nested `[spawn-new: QA [v2]] [P0] fix` keeps `[P0] fix`
  let depth = 0;
  let escaped = false;
  for (let i = 0; i < withoutCmd.length; i++) {
    const ch = withoutCmd[i]!;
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
        const inner = withoutCmd.slice(1, i);
        if (/^spawn-new\s*:/i.test(inner)) {
          return withoutCmd.slice(i + 1).trimStart();
        }
        return text.trimStart();
      }
    }
  }
  return text.trimStart();
}

function hasLeadingTargetToken(text: string): boolean {
  const rem = text.trimStart().replace(/^\/(?:oma-orchestration|reply-agent)\s+/i, "");
  const first = rem[0];
  if (first !== "[" && first !== "{") return false;
  const close = first === "[" ? "]" : "}";
  let depth = 0;
  let escaped = false;
  for (let i = 0; i < rem.length; i++) {
    const ch = rem[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === first) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return true;
    }
  }
  return false;
}

export function formatTargetedPrompt(opts: {
  slashPrefix?: string;
  dispatchMode: "existing" | "spawn-new-orchestrator";
  newOrchestratorRole?: string;
  spawnScope?: "nested-sub-orchestrator" | "new-session";
  recipient: PromptRecipient;
  body: string;
}): string {
  const trimmedBody = opts.body.trim();
  if (opts.dispatchMode === "spawn-new-orchestrator") {
    const role = (opts.newOrchestratorRole?.trim() || "Sub-Orchestrator").replace(/[\x00-\x1f\x7f]/g, "");
    // Only strip explicit `[spawn-new: ...]` / `{spawn-new: ...}` so user tags like `[P0]` survive!
    const cleanBody = stripLeadingSpawnNewDirective(trimmedBody);
    if (opts.spawnScope === "new-session") {
      return cleanBody ? `Role: ${role}\n\n${cleanBody}` : `Start a new dedicated orchestrator conversation with role: ${role}.`;
    }
    return `/oma-orchestration [spawn-new: ${escapeBracketToken(role)}] ${cleanBody}`.trim();
  }

  if (opts.recipient.mode === "target") {
    const exactStart = opts.recipient.syntaxToken;
    const prefix = opts.slashPrefix ? `${opts.slashPrefix} ` : "";
    if (/^\/(?:oma-orchestration|reply-agent)\s+[\[{]/i.test(trimmedBody)) {
      return trimmedBody;
    }
    // Preserve slashPrefix chip even when body already starts with `[Role]` from autocomplete
    if (trimmedBody.startsWith(exactStart)) {
      return `${prefix}${trimmedBody}`.trim();
    }
    return `${prefix}${exactStart} ${trimmedBody}`.trim();
  }

  if (
    opts.slashPrefix &&
    !/^\/(?:oma-orchestration|reply-agent)\s+/i.test(trimmedBody) &&
    hasLeadingTargetToken(trimmedBody)
  ) {
    return `${opts.slashPrefix} ${trimmedBody}`.trim();
  }
  return trimmedBody;
}
