/**
 * Secret redaction used by audit logging and provisioning diagnostics.
 * Covers provider tokens, GitHub/AWS/Slack/Google/Atlassian/GitLab tokens, JWTs, PEM private keys,
 * Authorization headers, URL credentials, query-string secrets, and JSON-escaped/quoted values.
 */
const PEM_BEGIN_REGEX = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;

function redactPemBlocks(input: string): string {
  const headers: Array<{ start: number; end: number; header: string }> = [];
  PEM_BEGIN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PEM_BEGIN_REGEX.exec(input)) !== null) {
    headers.push({ start: match.index, end: match.index + match[0].length, header: match[0] });
  }
  if (headers.length === 0) return input;
  let out = "";
  let cursor = 0;
  for (let i = 0; i < headers.length; i++) {
    const header = headers[i]!;
    if (header.start < cursor) continue;
    out += input.slice(cursor, header.start);
    const label = header.header.slice("-----BEGIN ".length, header.header.length - "-----".length);
    const endMarker = `-----END ${label}-----`;
    const nextLimit = i + 1 < headers.length ? headers[i + 1]!.start : input.length;
    const region = input.slice(header.end, nextLimit);
    const relEndIdx = region.indexOf(endMarker);
    if (relEndIdx !== -1) {
      out += "[REDACTED:PEM_KEY]";
      cursor = header.end + relEndIdx + endMarker.length;
    } else {
      out += "[REDACTED:PEM_KEY]";
      cursor = nextLimit;
    }
  }
  if (cursor < input.length) out += input.slice(cursor);
  return out;
}

const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string | ((...args: string[]) => string) }> = [
  { pattern: /sk-or-v1-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])/g, replacement: "[REDACTED:OPENROUTER_KEY]" },
  { pattern: /sk-ant-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])/g, replacement: "[REDACTED:ANTHROPIC_KEY]" },
  { pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g, replacement: "[REDACTED:OPENAI_KEY]" },
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}(?![A-Za-z0-9_])/g,
    replacement: "[REDACTED:GITHUB_TOKEN]",
  },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}(?![A-Za-z0-9_])/g, replacement: "[REDACTED:GITHUB_TOKEN]" },
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g, replacement: "[REDACTED:AWS_KEY]" },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g, replacement: "[REDACTED:SLACK_TOKEN]" },
  { pattern: /\bATATT3x[A-Za-z0-9_=-]{20,}(?![A-Za-z0-9_=-])/g, replacement: "[REDACTED:ATLASSIAN_TOKEN]" },
  { pattern: /\bAIza[0-9A-Za-z_-]{30,}(?![A-Za-z0-9_-])/g, replacement: "[REDACTED:GOOGLE_KEY]" },
  { pattern: /\bglpat-[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g, replacement: "[REDACTED:GITLAB_TOKEN]" },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g,
    replacement: "[REDACTED:JWT]",
  },
  { pattern: /\b(Bearer)\s+[A-Za-z0-9._~+\/-]{16,}=*/gi, replacement: (_m, prefix = "Bearer") => `${prefix} [REDACTED:BEARER]` },
  { pattern: /\b(Basic)\s+[A-Za-z0-9+\/_-]{16,}=*/gi, replacement: (_m, prefix = "Basic") => `${prefix} [REDACTED:BASIC]` },
  {
    pattern: /([a-zA-Z][a-zA-Z0-9+.-]{0,31}:\/\/)([^\s/:@?#]+):([^\s/@?#]+)@/g,
    replacement: (_m, scheme = "https://") => `${scheme}[REDACTED:URL_CREDS]@`,
  },
  {
    pattern:
      /((?:[?&#;]|&amp;|\\u0026)(?:api_key|apikey|access_token|refresh_token|id_token|client_secret|auth_token|private_token)=)(?!\[REDACTED:)([^&#;,\s"'\\)>}\]]+)/gi,
    replacement: (_m, prefix = "") => `${prefix}[REDACTED:QUERY_SECRET]`,
  },
  {
    pattern:
      /\b(?:PINCHTAB_TOKEN|ANTIGRAVITY_CSRF_TOKEN|x-codeium-csrf-token|AWS_SECRET_ACCESS_KEY)\s*([=:])\s*["']?([^\s,;}"']{4,})["']?/gi,
    replacement: (_m, sep = "=") => `${sep === ":" ? ":" : "="} [REDACTED:SECRET]`,
  },
  {
    pattern:
      /\b(api[_-]?key|apikey|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|password|passwd|secret)\s*([=:])\s*["']([^"']{6,})["']/gi,
    replacement: (_m, name = "SECRET", sep = "=") => `${name}${sep}"[REDACTED:SECRET]"`,
  },
];

export function redactSecrets(input: string): string {
  let out = redactPemBlocks(input);
  for (const rule of SECRET_PATTERNS) {
    out = out.replace(rule.pattern, rule.replacement as (...args: string[]) => string);
  }
  return out;
}

const SENSITIVE_KEY_REGEX =
  /(?:token|secret|password|passwd|api[_-]?key|apikey|authorization|cookie|credential|private[_-]?key|bearer)/i;

export function isSensitiveAuditKey(key: string): boolean {
  return SENSITIVE_KEY_REGEX.test(key);
}

export function sanitizeAuditValue(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeAuditValue(item));
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveAuditKey(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    out[key] = sanitizeAuditValue(child);
  }
  return out;
}
