/**
 * Parser-aware permission evaluator (deterministic, zero LLM calls).
 *
 * Ported from oh-my-openagent-pi's permission system:
 *   - shell/hook commands are tokenized without expanding bare `*` wildcards and without
 *     letting `&&`, `||`, `;`, `|`, backticks, or `$()` chain commands through a single rule;
 *   - Windows UNC (`\\\\server\\share`), device paths (`\\\\?\\`, `\\\\.\\`), NUL bytes, and
 *     `..` traversal escapes fail closed;
 *   - rules are evaluated last-match-wins with a default verdict of `"ask"` (never `"allow"`).
 */

export type PermissionVerdict = "allow" | "deny" | "ask";

export type PermissionOperation = "read" | "write" | "any";

export interface PermissionRule {
  id?: string;
  tool: string;
  pattern?: string;
  path?: string;
  verdict: PermissionVerdict;
  operation?: PermissionOperation;
}

export interface PermissionMount {
  root: string;
  verdict?: PermissionVerdict;
  readOnly?: boolean;
}

export interface PermissionRequest {
  tool: string;
  command?: string;
  path?: string;
  paths?: string[];
  cwd?: string;
  operation?: PermissionOperation;
  mountTable?: PermissionMount[];
}

export interface ShellParseResult {
  ok: boolean;
  raw: string;
  tokens: string[];
  segments: string[][];
  chained: boolean;
  commandSubstitution: boolean;
  metacharacters: string[];
  reason?: string;
}

export interface PermissionEvaluation {
  verdict: PermissionVerdict;
  reason: string;
  tool: string;
  matchedRule: string | null;
  blockedBy:
    | "none"
    | "rule"
    | "default"
    | "fail_closed"
    | "path"
    | "mount"
    | "metacharacter"
    | "wildcard";
  tokens: string[];
  segments: string[][];
  checkedPaths: string[];
  mount?: string | null;
}

const VERDICT_RANK: Record<PermissionVerdict, number> = { allow: 0, ask: 1, deny: 2 };

const VALID_VERDICTS = new Set<string>(["allow", "deny", "ask"]);

const CHAIN_METACHARACTERS = new Set(["&&", "||", ";", "|", "\n", "&"]);

const DEVICE_PATH_RE = /^[\\/]{2}[?.][\\/]/;
const UNC_PATH_RE = /^[\\/]{2}[^\\/]/;
const EMBEDDED_DEVICE_RE = /\\\\[?.]\\/;
const EMBEDDED_UNC_RE = /\\\\[^\\/\s]+\\[^\\/\s]+/;

function moreRestrictive(a: PermissionVerdict, b: PermissionVerdict): PermissionVerdict {
  return VERDICT_RANK[a] >= VERDICT_RANK[b] ? a : b;
}

export type PathSecurityKind =
  | "empty"
  | "invalid"
  | "device"
  | "unc"
  | "posix-abs"
  | "drive-abs"
  | "drive-rel"
  | "relative";

export function classifyPathSecurity(raw: string): PathSecurityKind {
  if (!raw) return "empty";
  if (raw.includes("\0")) return "invalid";
  if (DEVICE_PATH_RE.test(raw)) return "device";
  if (UNC_PATH_RE.test(raw)) return "unc";
  if (/^[A-Za-z]:[\\/]/.test(raw)) return "drive-abs";
  if (/^[A-Za-z]:/.test(raw)) return "drive-rel";
  if (raw.startsWith("/")) return "posix-abs";
  return "relative";
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

function canonicalPath(value: string): string {
  return /^[A-Za-z]:/.test(value) ? value.toLowerCase() : value;
}

interface ResolvedPath {
  normalized: string;
  isAbsolute: boolean;
  escapedAboveRoot: boolean;
  hadTraversal: boolean;
  drive: string | null;
}

export function resolvePermissionPath(raw: string, cwd?: string): ResolvedPath {
  const rawNorm = normalizeSlashes(raw);
  const kind = classifyPathSecurity(raw);
  let prefix = "";
  let rest = rawNorm;

  if (kind === "drive-abs") {
    prefix = `${rawNorm.slice(0, 2).toLowerCase()}/`;
    rest = rawNorm.slice(3);
  } else if (kind === "drive-rel") {
    prefix = "";
    rest = rawNorm.slice(2);
  } else if (rawNorm.startsWith("/")) {
    prefix = "/";
    rest = rawNorm.replace(/^\/+/, "");
  } else if (cwd && cwd.trim()) {
    const baseKind = classifyPathSecurity(cwd.trim());
    if (baseKind === "posix-abs" || baseKind === "drive-abs") {
      const base = resolvePermissionPath(cwd.trim(), undefined);
      prefix = base.drive ? `${base.drive}/` : "/";
      const baseRest = base.normalized.replace(/^[A-Za-z]:\//, "").replace(/^\/+/, "");
      rest = `${baseRest}/${rest}`;
    }
  }

  const rawSegments = rest.split("/");
  const hadTraversal = rawSegments.some((segment) => segment === "..");
  const out: string[] = [];
  let escapedAboveRoot = false;
  for (const segment of rawSegments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (out.length > 0) out.pop();
      else escapedAboveRoot = true;
      continue;
    }
    out.push(segment);
  }

  let normalized: string;
  if (prefix === "/") normalized = `/${out.join("/")}`;
  else if (prefix) normalized = `${prefix}${out.join("/")}`;
  else normalized = out.join("/");

  return {
    normalized,
    isAbsolute: prefix !== "",
    escapedAboveRoot,
    hadTraversal,
    drive: /^[A-Za-z]:/.test(prefix) ? prefix.slice(0, 2).toLowerCase() : null,
  };
}

function isWithinRoot(candidate: string, root: string): boolean {
  const c = canonicalPath(candidate);
  const r = canonicalPath(root);
  if (r === "/") return c.startsWith("/");
  const trimmed = r.replace(/\/+$/, "");
  return c === trimmed || c.startsWith(`${trimmed}/`);
}

interface ResolvedMount {
  root: string;
  verdict?: PermissionVerdict;
  readOnly: boolean;
}

function resolveMounts(mounts: PermissionMount[] | undefined, cwd?: string): ResolvedMount[] {
  if (!mounts || mounts.length === 0) return [];
  const out: ResolvedMount[] = [];
  for (const mount of mounts) {
    if (!mount || typeof mount.root !== "string" || !mount.root.trim()) continue;
    const kind = classifyPathSecurity(mount.root);
    if (kind === "invalid" || kind === "unc" || kind === "device") continue;
    const resolved = resolvePermissionPath(mount.root, cwd);
    if (resolved.escapedAboveRoot) continue;
    out.push({
      root: resolved.normalized,
      ...(mount.verdict && VALID_VERDICTS.has(mount.verdict) ? { verdict: mount.verdict } : {}),
      readOnly: mount.readOnly === true,
    });
  }
  return out;
}

function matchMount(normalizedPath: string, mounts: ResolvedMount[]): ResolvedMount | null {
  let best: ResolvedMount | null = null;
  for (const mount of mounts) {
    if (!isWithinRoot(normalizedPath, mount.root)) continue;
    if (!best || mount.root.length > best.root.length) best = mount;
  }
  return best;
}

export function tokenizeShellCommand(command: string): ShellParseResult {
  const raw = String(command ?? "");
  const tokens: string[] = [];
  const segments: string[][] = [];
  const metacharacters: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: '"' | "'" | null = null;
  let chained = false;
  let commandSubstitution = false;

  const flushToken = () => {
    if (hasToken) {
      tokens.push(current);
      current = "";
      hasToken = false;
    }
  };
  const flushSegment = () => {
    flushToken();
    if (tokens.length > 0) segments.push(tokens.slice());
    tokens.length = 0;
  };

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1] ?? "";

    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      hasToken = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === "\\" && (next === '"' || next === "\\")) {
        current += next;
        i += 1;
        hasToken = true;
        continue;
      }
      if (ch === "`" || (ch === "$" && next === "(")) {
        commandSubstitution = true;
        metacharacters.push(ch === "`" ? "`" : "$(");
      }
      current += ch;
      hasToken = true;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "\\") {
      if (next) {
        const escapeTarget = /[\s"'\\;|&<>()`$]/.test(next);
        if (escapeTarget) {
          current += next;
          i += 1;
        } else {
          // Preserve Windows drive-letter path separators instead of collapsing them.
          current += "\\";
        }
      } else {
        current += "\\";
      }
      hasToken = true;
      continue;
    }
    if (ch === "`") {
      commandSubstitution = true;
      metacharacters.push("`");
      current += ch;
      hasToken = true;
      continue;
    }
    if (ch === "$" && next === "(") {
      commandSubstitution = true;
      metacharacters.push("$(");
      current += "$(";
      hasToken = true;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      flushToken();
      continue;
    }
    if (ch === "&" && next === "&") {
      flushSegment();
      chained = true;
      metacharacters.push("&&");
      i += 1;
      continue;
    }
    if (ch === "|" && next === "|") {
      flushSegment();
      chained = true;
      metacharacters.push("||");
      i += 1;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "\r") {
      flushSegment();
      chained = true;
      metacharacters.push(ch === "\r" ? "\n" : ch);
      continue;
    }
    if (ch === ">" || ch === "<" || ch === "(" || ch === ")") {
      metacharacters.push(ch);
      current += ch;
      hasToken = true;
      continue;
    }
    current += ch;
    hasToken = true;
  }

  const unbalanced = quote !== null;
  flushSegment();
  const result: ShellParseResult = {
    ok: !unbalanced,
    raw,
    tokens: segments[0] ?? [],
    segments,
    chained,
    commandSubstitution,
    metacharacters,
  };
  if (unbalanced) result.reason = "unbalanced quotes";
  return result;
}

function tokenGlobMatch(pattern: string, value: string): boolean {
  if (pattern === value) return true;
  if (!pattern.includes("*") && !pattern.includes("?")) return false;
  let p = 0;
  let v = 0;
  let star = -1;
  let match = 0;
  while (v < value.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === value[v])) {
      p += 1;
      v += 1;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p;
      match = v;
      p += 1;
    } else if (star !== -1) {
      p = star + 1;
      match += 1;
      v = match;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}

function tokenizePattern(pattern: string): string[] | null {
  const parsed = tokenizeShellCommand(pattern);
  if (!parsed.ok || parsed.commandSubstitution || parsed.chained) return null;
  for (const metachar of parsed.metacharacters) {
    if (!CHAIN_METACHARACTERS.has(metachar)) return null;
  }
  return parsed.tokens;
}

export function matchCommandPattern(pattern: string, segmentTokens: readonly string[]): boolean {
  const trimmed = String(pattern ?? "").trim();
  if (!trimmed || trimmed === "*") return false;
  const patternTokens = tokenizePattern(trimmed);
  if (!patternTokens || patternTokens.length === 0) return false;
  if (patternTokens.length === 1 && patternTokens[0] === "*") return false;

  if (patternTokens.length === 1 && patternTokens[0]!.includes("*")) {
    return segmentTokens.length === 1 && tokenGlobMatch(patternTokens[0]!, segmentTokens[0]!);
  }
  const last = patternTokens[patternTokens.length - 1]!;
  if (last === "*") {
    const prefix = patternTokens.slice(0, -1);
    if (prefix.length === 0) return false;
    if (segmentTokens.length < prefix.length) return false;
    for (let i = 0; i < prefix.length; i++) {
      if (!tokenGlobMatch(prefix[i]!, segmentTokens[i]!)) return false;
    }
    return true;
  }
  if (segmentTokens.length !== patternTokens.length) return false;
  for (let i = 0; i < patternTokens.length; i++) {
    if (!tokenGlobMatch(patternTokens[i]!, segmentTokens[i]!)) return false;
  }
  return true;
}

function pathSegmentGlobMatch(patternSeg: string, valueSeg: string): boolean {
  return tokenGlobMatch(canonicalPath(patternSeg), canonicalPath(valueSeg));
}

export function matchPathPattern(pattern: string, normalizedPath: string): boolean {
  const trimmed = String(pattern ?? "").trim();
  if (!trimmed || trimmed === "*") return false;
  const kind = classifyPathSecurity(trimmed);
  if (kind === "invalid" || kind === "unc" || kind === "device" || kind === "drive-rel") return false;
  const patNorm = normalizeSlashes(trimmed);
  const candidate = canonicalPath(normalizedPath);
  const patSegments = patNorm.split("/");
  const valueSegments = candidate.split("/");

  const pLen = patSegments.length;
  const vLen = valueSegments.length;
  // Iterative DP avoids exponential backtracking on repeated `**` segments.
  let next = new Uint8Array(vLen + 1);
  next[vLen] = 1;
  for (let pi = pLen - 1; pi >= 0; pi--) {
    const cur = new Uint8Array(vLen + 1);
    const pSeg = patSegments[pi]!;
    if (pSeg === "**") {
      cur[vLen] = next[vLen]!;
      for (let vi = vLen - 1; vi >= 0; vi--) {
        cur[vi] = next[vi]! || cur[vi + 1]! ? 1 : 0;
      }
    } else {
      for (let vi = vLen - 1; vi >= 0; vi--) {
        cur[vi] = pathSegmentGlobMatch(pSeg, valueSegments[vi]!) && next[vi + 1]! ? 1 : 0;
      }
    }
    next = cur;
  }
  return next[0] === 1;
}

function ruleMatchesRequest(rule: PermissionRule, request: PermissionRequest, segmentTokens: readonly string[]): boolean {
  if (!rule || typeof rule !== "object") return false;
  if (typeof rule.tool !== "string" || !rule.tool || rule.tool === "*") return false;
  if (rule.tool !== request.tool) return false;
  if (!VALID_VERDICTS.has(rule.verdict)) return false;
  const ruleOp = rule.operation ?? "any";
  const reqOp = request.operation ?? "any";
  if (ruleOp !== "any" && reqOp !== "any" && ruleOp !== reqOp) return false;
  if (ruleOp !== "any" && reqOp === "any") return false;
  if (rule.pattern !== undefined && rule.path !== undefined) {
    return matchCommandPattern(rule.pattern, segmentTokens) && pathMatchesAnyRulePath(rule.path, request);
  }
  if (rule.pattern !== undefined) return matchCommandPattern(rule.pattern, segmentTokens);
  if (rule.path !== undefined) return pathMatchesAnyRulePath(rule.path, request);
  return true;
}

function pathMatchesAnyRulePath(pattern: string, request: PermissionRequest): boolean {
  const paths = collectRequestPaths(request);
  if (paths.length === 0) return false;
  return paths.some((candidate) => {
    const resolved = resolvePermissionPath(candidate, request.cwd);
    return matchPathPattern(pattern, resolved.normalized);
  });
}

function collectRequestPaths(request: PermissionRequest): string[] {
  const out: string[] = [];
  if (typeof request.path === "string" && request.path) out.push(request.path);
  if (Array.isArray(request.paths)) {
    for (const candidate of request.paths) {
      if (typeof candidate === "string" && candidate) out.push(candidate);
    }
  }
  return out;
}

function applyRules(
  request: PermissionRequest,
  rules: readonly PermissionRule[],
  segmentTokens: readonly string[],
): { verdict: PermissionVerdict; matchedRule: string | null; rejectedWildcard: boolean } {
  let verdict: PermissionVerdict = "ask";
  let matchedRule: string | null = null;
  let rejectedWildcard = false;
  for (const rule of rules ?? []) {
    if (rule && (rule.pattern === "*" || rule.tool === "*")) {
      rejectedWildcard = true;
      continue;
    }
    if (!ruleMatchesRequest(rule, request, segmentTokens)) continue;
    verdict = rule.verdict;
    matchedRule = rule.id ?? `${rule.tool}${rule.pattern ? `:${rule.pattern}` : ""}${rule.path ? `:${rule.path}` : ""}`;
  }
  return { verdict, matchedRule, rejectedWildcard };
}

function tokenPathCandidates(token: string): string[] {
  const out = [token];
  const eq = token.indexOf("=");
  if (eq > 0 && eq < token.length - 1) out.push(token.slice(eq + 1));
  return out;
}

function looksLikePathToken(token: string): boolean {
  if (!token) return false;
  return (
    token.includes("/") ||
    token.includes("\\") ||
    token === "." ||
    token === ".." ||
    /^[A-Za-z]:/.test(token) ||
    token.startsWith("./") ||
    token.startsWith("../")
  );
}

interface CommandPathCheck {
  verdict: PermissionVerdict | null;
  reason?: string;
  blockedBy?: PermissionEvaluation["blockedBy"];
  checkedPaths: string[];
}

function checkCommandPaths(
  segments: string[][],
  raw: string,
  request: PermissionRequest,
  mounts: ResolvedMount[],
): CommandPathCheck {
  const checkedPaths: string[] = [];
  const operation = request.operation ?? "any";

  if (EMBEDDED_DEVICE_RE.test(raw)) {
    return {
      verdict: "deny",
      reason: "fail-closed: Windows device path namespace is blocked",
      blockedBy: "path",
      checkedPaths,
    };
  }
  if (EMBEDDED_UNC_RE.test(raw)) {
    return {
      verdict: "deny",
      reason: "fail-closed: Windows UNC network path is blocked",
      blockedBy: "path",
      checkedPaths,
    };
  }

  let combined: PermissionVerdict | null = null;
  let reason: string | undefined;
  let blockedBy: PermissionEvaluation["blockedBy"] | undefined;

  for (const segment of segments) {
    for (const token of segment) {
      for (const candidate of tokenPathCandidates(token)) {
        const kind = classifyPathSecurity(candidate);
        if (kind === "invalid") {
          return { verdict: "deny", reason: "fail-closed: NUL byte in path", blockedBy: "path", checkedPaths };
        }
        if (kind === "device") {
          return {
            verdict: "deny",
            reason: "fail-closed: Windows device path namespace is blocked",
            blockedBy: "path",
            checkedPaths,
          };
        }
        if (kind === "unc") {
          return {
            verdict: "deny",
            reason: "fail-closed: Windows UNC network path is blocked",
            blockedBy: "path",
            checkedPaths,
          };
        }
        if (kind === "drive-rel") {
          return {
            verdict: "deny",
            reason: "fail-closed: drive-relative path is ambiguous",
            blockedBy: "path",
            checkedPaths,
          };
        }
        if (!looksLikePathToken(candidate)) continue;
        if (kind === "empty") continue;

        const resolved = resolvePermissionPath(candidate, request.cwd);
        checkedPaths.push(resolved.normalized);

        if (resolved.hadTraversal) {
          if (resolved.escapedAboveRoot) {
            return {
              verdict: "deny",
              reason: "fail-closed: `..` traversal escapes the root",
              blockedBy: "path",
              checkedPaths,
            };
          }
          if (mounts.length > 0) {
            if (!matchMount(resolved.normalized, mounts)) {
              return {
                verdict: "deny",
                reason: "fail-closed: `..` traversal escapes the allowed mounts",
                blockedBy: "path",
                checkedPaths,
              };
            }
          } else if (!request.cwd) {
            return {
              verdict: "deny",
              reason: "fail-closed: `..` traversal cannot be contained without cwd/mount table",
              blockedBy: "path",
              checkedPaths,
            };
          } else {
            const cwdResolved = resolvePermissionPath(request.cwd, undefined);
            if (!isWithinRoot(resolved.normalized, cwdResolved.normalized)) {
              return {
                verdict: "deny",
                reason: "fail-closed: `..` traversal escapes the working directory",
                blockedBy: "path",
                checkedPaths,
              };
            }
          }
        }

        if (mounts.length > 0 && resolved.isAbsolute) {
          const mount = matchMount(resolved.normalized, mounts);
          if (!mount) {
            combined = moreRestrictive(combined ?? "allow", "ask");
            reason = reason ?? "path is outside the allowed mount table (fail-closed ask)";
            blockedBy = blockedBy ?? "mount";
          } else if (mount.readOnly && operation === "write") {
            return {
              verdict: "deny",
              reason: `fail-closed: mount ${mount.root} is read-only`,
              blockedBy: "mount",
              checkedPaths,
            };
          } else if (mount.verdict) {
            combined = moreRestrictive(combined ?? "allow", mount.verdict);
            if (mount.verdict !== "allow") {
              reason = reason ?? `mount ${mount.root} verdict is ${mount.verdict}`;
              blockedBy = blockedBy ?? "mount";
            }
          }
        }
      }
    }
  }

  return { verdict: combined, ...(reason ? { reason } : {}), ...(blockedBy ? { blockedBy } : {}), checkedPaths };
}

function evaluateCommand(
  request: PermissionRequest,
  rules: readonly PermissionRule[],
  mounts: ResolvedMount[],
): PermissionEvaluation {
  const command = String(request.command ?? "");
  const parsed = tokenizeShellCommand(command);
  const base: PermissionEvaluation = {
    verdict: "ask",
    reason: "default verdict is ask",
    tool: request.tool,
    matchedRule: null,
    blockedBy: "default",
    tokens: parsed.tokens,
    segments: parsed.segments,
    checkedPaths: [],
    mount: null,
  };

  if (!parsed.ok) {
    return {
      ...base,
      verdict: "ask",
      reason: `fail-closed: ${parsed.reason ?? "unparseable shell command"}`,
      blockedBy: "fail_closed",
    };
  }
  if (parsed.commandSubstitution) {
    return {
      ...base,
      verdict: "ask",
      reason: "fail-closed: command substitution cannot be statically evaluated",
      blockedBy: "metacharacter",
    };
  }
  for (const metachar of parsed.metacharacters) {
    if (!CHAIN_METACHARACTERS.has(metachar)) {
      return {
        ...base,
        verdict: "ask",
        reason: `fail-closed: shell metacharacter "${metachar}" cannot be authorized`,
        blockedBy: "metacharacter",
      };
    }
  }
  if (parsed.segments.length === 0) {
    return { ...base, verdict: "ask", reason: "fail-closed: empty command", blockedBy: "fail_closed" };
  }

  const pathCheck = checkCommandPaths(parsed.segments, command, request, mounts);
  if (pathCheck.verdict === "deny") {
    return {
      ...base,
      verdict: "deny",
      reason: pathCheck.reason ?? "fail-closed: unsafe path",
      blockedBy: pathCheck.blockedBy ?? "path",
      checkedPaths: pathCheck.checkedPaths,
    };
  }

  let combined: PermissionVerdict = "allow";
  let matchedRule: string | null = null;
  let reason = "";
  let blockedBy: PermissionEvaluation["blockedBy"] = "rule";
  let anyWildcard = false;

  for (const segment of parsed.segments) {
    const outcome = applyRules(request, rules, segment);
    anyWildcard = anyWildcard || outcome.rejectedWildcard;
    if (outcome.verdict === "deny") {
      combined = "deny";
      matchedRule = outcome.matchedRule;
      reason = `denied by rule ${outcome.matchedRule ?? "unknown"}`;
      blockedBy = "rule";
      break;
    }
    if (outcome.verdict === "ask") {
      combined = "ask";
      matchedRule = matchedRule ?? outcome.matchedRule;
      reason =
        outcome.matchedRule === null
          ? anyWildcard
            ? "default verdict is ask (bare `*` wildcard rules never widen)"
            : "default verdict is ask (no matching allow rule)"
          : `rule ${outcome.matchedRule} requires confirmation`;
      blockedBy = outcome.matchedRule === null ? (anyWildcard ? "wildcard" : "default") : "rule";
      continue;
    }
    matchedRule = matchedRule ?? outcome.matchedRule;
    reason = reason || `allowed by rule ${outcome.matchedRule ?? "unknown"}`;
  }

  if (pathCheck.verdict === "ask") {
    combined = moreRestrictive(combined, "ask");
    if (combined === "ask" && blockedBy === "rule") {
      reason = pathCheck.reason ?? reason;
      blockedBy = pathCheck.blockedBy ?? "mount";
    }
  }

  return {
    ...base,
    verdict: combined,
    reason: reason || (combined === "allow" ? "allowed by rule" : "default verdict is ask"),
    matchedRule,
    blockedBy: combined === "allow" ? "rule" : blockedBy,
    checkedPaths: pathCheck.checkedPaths,
  };
}

function evaluatePaths(
  request: PermissionRequest,
  rules: readonly PermissionRule[],
  mounts: ResolvedMount[],
): PermissionEvaluation {
  const paths = collectRequestPaths(request);
  const base: PermissionEvaluation = {
    verdict: "ask",
    reason: "default verdict is ask",
    tool: request.tool,
    matchedRule: null,
    blockedBy: "default",
    tokens: [],
    segments: [],
    checkedPaths: [],
    mount: null,
  };
  if (paths.length === 0) {
    return { ...base, reason: "no path supplied", blockedBy: "default" };
  }

  const operation = request.operation ?? "any";
  let combined: PermissionVerdict = "allow";
  let reason = "";
  let matchedRule: string | null = null;
  let blockedBy: PermissionEvaluation["blockedBy"] = "rule";
  const checkedPaths: string[] = [];
  let selectedMount: string | null = null;

  for (const rawPath of paths) {
    const kind = classifyPathSecurity(rawPath);
    if (kind === "invalid") {
      return { ...base, verdict: "deny", reason: "fail-closed: NUL byte in path", blockedBy: "path" };
    }
    if (kind === "device") {
      return {
        ...base,
        verdict: "deny",
        reason: "fail-closed: Windows device path namespace is blocked",
        blockedBy: "path",
      };
    }
    if (kind === "unc") {
      return {
        ...base,
        verdict: "deny",
        reason: "fail-closed: Windows UNC network path is blocked",
        blockedBy: "path",
      };
    }
    if (kind === "drive-rel") {
      return { ...base, verdict: "deny", reason: "fail-closed: drive-relative path is ambiguous", blockedBy: "path" };
    }

    const resolved = resolvePermissionPath(rawPath, request.cwd);
    checkedPaths.push(resolved.normalized);

    if (resolved.hadTraversal) {
      if (resolved.escapedAboveRoot) {
        return {
          ...base,
          verdict: "deny",
          reason: "fail-closed: `..` traversal escapes the root",
          blockedBy: "path",
          checkedPaths,
        };
      }
      if (mounts.length > 0 && !matchMount(resolved.normalized, mounts)) {
        return {
          ...base,
          verdict: "deny",
          reason: "fail-closed: `..` traversal escapes the allowed mounts",
          blockedBy: "path",
          checkedPaths,
        };
      }
      if (mounts.length === 0) {
        if (!request.cwd) {
          return {
            ...base,
            verdict: "deny",
            reason: "fail-closed: `..` traversal cannot be contained without cwd/mount table",
            blockedBy: "path",
            checkedPaths,
          };
        }
        const cwdResolved = resolvePermissionPath(request.cwd, undefined);
        if (!isWithinRoot(resolved.normalized, cwdResolved.normalized)) {
          return {
            ...base,
            verdict: "deny",
            reason: "fail-closed: `..` traversal escapes the working directory",
            blockedBy: "path",
            checkedPaths,
          };
        }
      }
    }

    const outcome = applyRules(request, rules, []);
    let verdict = outcome.verdict;
    let entryReason =
      outcome.matchedRule === null
        ? outcome.rejectedWildcard
          ? "default verdict is ask (bare `*` wildcard rules never widen)"
          : "default verdict is ask (no matching rule)"
        : verdict === "allow"
        ? `allowed by rule ${outcome.matchedRule}`
        : verdict === "deny"
        ? `denied by rule ${outcome.matchedRule}`
        : `rule ${outcome.matchedRule} requires confirmation`;
    let entryBlockedBy: PermissionEvaluation["blockedBy"] =
      outcome.matchedRule === null ? (outcome.rejectedWildcard ? "wildcard" : "default") : "rule";

    if (mounts.length > 0) {
      const mount = matchMount(resolved.normalized, mounts);
      if (!mount) {
        verdict = moreRestrictive(verdict, "ask");
        if (verdict === "ask" && entryBlockedBy === "rule") {
          entryReason = "path is outside the allowed mount table (fail-closed ask)";
          entryBlockedBy = "mount";
        }
      } else {
        selectedMount = longerRoot(selectedMount, mount.root);
        if (mount.readOnly && operation === "write") {
          verdict = "deny";
          entryReason = `fail-closed: mount ${mount.root} is read-only`;
          entryBlockedBy = "mount";
        } else if (mount.verdict) {
          const before = verdict;
          verdict = moreRestrictive(verdict, mount.verdict);
          if (verdict !== before && verdict !== "allow") {
            entryReason = `mount ${mount.root} verdict is ${mount.verdict}`;
            entryBlockedBy = "mount";
          }
        }
      }
    }

    if (VERDICT_RANK[verdict] > VERDICT_RANK[combined]) {
      combined = verdict;
      reason = entryReason;
      matchedRule = outcome.matchedRule;
      blockedBy = entryBlockedBy;
    } else if (combined === "allow" && verdict === "allow" && !reason) {
      reason = entryReason;
      matchedRule = outcome.matchedRule;
      blockedBy = entryBlockedBy;
    }
  }

  return {
    ...base,
    verdict: combined,
    reason: reason || (combined === "allow" ? "allowed by rule" : "default verdict is ask"),
    matchedRule,
    blockedBy: combined === "allow" ? "rule" : blockedBy,
    checkedPaths,
    mount: selectedMount,
  };
}

function longerRoot(current: string | null, next: string): string {
  if (!current) return next;
  return next.length > current.length ? next : current;
}

export function evaluateShellPermission(
  command: string,
  rules: readonly PermissionRule[] = [],
  options: { cwd?: string; operation?: PermissionOperation; mountTable?: PermissionMount[]; tool?: string } = {},
): PermissionEvaluation {
  return evaluatePermission(
    {
      tool: options.tool ?? "Bash",
      command,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.operation !== undefined ? { operation: options.operation } : {}),
      ...(options.mountTable !== undefined ? { mountTable: options.mountTable } : {}),
    },
    rules,
  );
}

export function evaluatePathPermission(
  path: string,
  rules: readonly PermissionRule[] = [],
  options: { cwd?: string; operation?: PermissionOperation; mountTable?: PermissionMount[]; tool?: string } = {},
): PermissionEvaluation {
  return evaluatePermission(
    {
      tool: options.tool ?? "Read",
      path,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.operation !== undefined ? { operation: options.operation } : {}),
      ...(options.mountTable !== undefined ? { mountTable: options.mountTable } : {}),
    },
    rules,
  );
}

export function evaluatePermission(
  request: PermissionRequest,
  rules: readonly PermissionRule[] = [],
): PermissionEvaluation {
  const tool = typeof request?.tool === "string" && request.tool ? request.tool : "unknown";
  const normalizedRequest: PermissionRequest = { ...request, tool };
  const mounts = resolveMounts(normalizedRequest.mountTable, normalizedRequest.cwd);

  const hasCommand = typeof normalizedRequest.command === "string";
  const hasPath = collectRequestPaths(normalizedRequest).length > 0;

  if (hasCommand && hasPath) {
    const commandEval = evaluateCommand(normalizedRequest, rules, mounts);
    const pathEval = evaluatePaths(normalizedRequest, rules, mounts);
    const verdict = moreRestrictive(commandEval.verdict, pathEval.verdict);
    const source = commandEval.verdict === verdict ? commandEval : pathEval;
    return {
      ...commandEval,
      verdict,
      reason: source.reason,
      matchedRule: source.matchedRule ?? commandEval.matchedRule ?? pathEval.matchedRule,
      blockedBy: source.blockedBy,
      checkedPaths: [...commandEval.checkedPaths, ...pathEval.checkedPaths],
      mount: pathEval.mount ?? commandEval.mount ?? null,
    };
  }
  if (hasCommand) return evaluateCommand(normalizedRequest, rules, mounts);
  if (hasPath) return evaluatePaths(normalizedRequest, rules, mounts);

  const outcome = applyRules(normalizedRequest, rules, []);
  return {
    verdict: outcome.verdict,
    reason:
      outcome.matchedRule === null
        ? outcome.rejectedWildcard
          ? "default verdict is ask (bare `*` wildcard rules never widen)"
          : "default verdict is ask (no matching rule)"
        : outcome.verdict === "allow"
        ? `allowed by rule ${outcome.matchedRule}`
        : outcome.verdict === "deny"
        ? `denied by rule ${outcome.matchedRule}`
        : `rule ${outcome.matchedRule} requires confirmation`,
    tool,
    matchedRule: outcome.matchedRule,
    blockedBy: outcome.matchedRule === null ? (outcome.rejectedWildcard ? "wildcard" : "default") : "rule",
    tokens: [],
    segments: [],
    checkedPaths: [],
    mount: null,
  };
}
