const PEM_BEGIN_REGEX = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;

interface PemHeader {
  start: number;
  end: number;
  label: string;
}

function findPemHeaders(input: string): PemHeader[] {
  const headers: PemHeader[] = [];
  PEM_BEGIN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PEM_BEGIN_REGEX.exec(input)) !== null) {
    const header = match[0];
    headers.push({
      start: match.index,
      end: match.index + header.length,
      label: header.slice("-----BEGIN ".length, header.length - "-----".length),
    });
  }
  return headers;
}

function redactPemBlocks(input: string): string {
  // Single forward pass collecting private-key BEGIN headers guarantees strict O(n) time
  // even on thousands of repeated unclosed headers, and ignores non-key BEGIN markers.
  if (!input.includes("-----END ")) {
    const matches = input.match(PEM_BEGIN_REGEX);
    if (!matches || matches.length === 0) return input;
    const firstIndex = input.indexOf(matches[0]!);
    return (
      input.slice(0, firstIndex) +
      "[REDACTED:PEM_KEY]" +
      "\n[REDACTED:PEM_KEY]".repeat(matches.length - 1)
    );
  }
  const headers = findPemHeaders(input);
  if (headers.length === 0) {
    return input;
  }

  const parts: string[] = [];
  let cursor = 0;
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i]!;
    if (h.start < cursor) {
      continue;
    }
    parts.push(input.slice(cursor, h.start));
    const endMarker = `-----END ${h.label}-----`;
    const nextLimit = i + 1 < headers.length ? headers[i + 1]!.start : input.length;
    const region = input.slice(h.end, nextLimit);
    const relEndIdx = region.indexOf(endMarker);

    if (relEndIdx !== -1) {
      parts.push("[REDACTED:PEM_KEY]");
      cursor = h.end + relEndIdx + endMarker.length;
    } else if (i + 1 < headers.length) {
      parts.push("[REDACTED:PEM_KEY]\n");
      cursor = nextLimit;
    } else {
      parts.push("[REDACTED:PEM_KEY]");
      cursor = input.length;
    }
  }
  if (cursor < input.length) {
    parts.push(input.slice(cursor));
  }
  return parts.join("");
}

type PatternGate = (source: string, lower: string) => boolean;

interface SecretRule {
  pattern: RegExp;
  replace: string | ((...args: string[]) => string);
  gate?: PatternGate;
}

const SECRET_KEY_NAMES = [
  "pinchtab_token",
  "antigravity_csrf_token",
  "x-codeium-csrf-token",
  "aws_secret_access_key",
] as const;

const QUERY_SECRET_KEYS = [
  "api_key",
  "apikey",
  "access_token",
  "refresh_token",
  "id_token",
  "client_secret",
  "auth_token",
  "private_token",
] as const;

const hasAny = (haystack: string, needles: readonly string[]): boolean => {
  for (const needle of needles) {
    if (haystack.includes(needle)) return true;
  }
  return false;
};

const hasSecretKeyName: PatternGate = (_source, lower) => hasAny(lower, SECRET_KEY_NAMES);
const hasQuerySecretKey: PatternGate = (_source, lower) => hasAny(lower, QUERY_SECRET_KEYS);
const hasEncodedSecretParam =
  (prefixes: readonly string[]): PatternGate =>
  (_source, lower) =>
    hasAny(lower, QUERY_SECRET_KEYS) && hasAny(lower, prefixes);

const SECRET_PATTERNS: readonly SecretRule[] = [
  {
    pattern: /sk-or-v1-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])/g,
    replace: "[REDACTED:OPENROUTER_KEY]",
    gate: (_source, lower) => lower.includes("sk-or-v1-"),
  },
  {
    pattern: /sk-ant-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])/g,
    replace: "[REDACTED:ANTHROPIC_KEY]",
    gate: (_source, lower) => lower.includes("sk-ant-"),
  },
  {
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
    replace: "[REDACTED:OPENAI_KEY]",
    gate: (_source, lower) => lower.includes("sk-"),
  },
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}(?![A-Za-z0-9_])/g,
    replace: "[REDACTED:GITHUB_TOKEN]",
    gate: (_source, lower) => hasAny(lower, ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"]),
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}(?![A-Za-z0-9_])/g,
    replace: "[REDACTED:GITHUB_TOKEN]",
    gate: (_source, lower) => lower.includes("github_pat_"),
  },
  {
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g,
    replace: "[REDACTED:AWS_KEY]",
    gate: (_source, lower) => hasAny(lower, ["akia", "asia"]),
  },
  {
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g,
    replace: "[REDACTED:SLACK_TOKEN]",
    gate: (_source, lower) => hasAny(lower, ["xoxb-", "xoxa-", "xoxp-", "xoxr-", "xoxs-"]),
  },
  {
    pattern: /\bATATT3x[A-Za-z0-9_=-]{20,}(?![A-Za-z0-9_=-])/g,
    replace: "[REDACTED:ATLASSIAN_TOKEN]",
    gate: (_source, lower) => lower.includes("atatt3x"),
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{30,}(?![A-Za-z0-9_-])/g,
    replace: "[REDACTED:GOOGLE_KEY]",
    gate: (_source, lower) => lower.includes("aiza"),
  },
  {
    pattern: /\bya29\.[A-Za-z0-9._-]{20,}(?![A-Za-z0-9._-])/g,
    replace: "[REDACTED:GOOGLE_OAUTH]",
    gate: (_source, lower) => lower.includes("ya29."),
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g,
    replace: "[REDACTED:JWT]",
    gate: (_source, lower) => lower.includes("eyj"),
  },
  {
    pattern: /((?:\\?"|\b)(?:PINCHTAB_TOKEN|ANTIGRAVITY_CSRF_TOKEN|x-codeium-csrf-token|AWS_SECRET_ACCESS_KEY)\\?"?\s*[:=]\s*\\")((?:\\(?!["\\])|\\\\|[^"\\])*)(\\"|(?="|$))/gi,
    replace: "$1[REDACTED:SECRET]$3",
    gate: (source, lower) => hasSecretKeyName(source, lower) && source.includes('\\"'),
  },
  {
    pattern: /((?:"|\b)(?:PINCHTAB_TOKEN|ANTIGRAVITY_CSRF_TOKEN|x-codeium-csrf-token|AWS_SECRET_ACCESS_KEY)"?\s*[:=]\s*")((?:\\.|[^"\\])*)("|$)/gi,
    replace: "$1[REDACTED:SECRET]$3",
    gate: (source, lower) => hasSecretKeyName(source, lower) && source.includes('"'),
  },
  {
    pattern: /((?:'|\b)(?:PINCHTAB_TOKEN|ANTIGRAVITY_CSRF_TOKEN|x-codeium-csrf-token|AWS_SECRET_ACCESS_KEY)'?\s*[:=]\s*')((?:\\.|[^'\\])*)('|$)/gi,
    replace: "$1[REDACTED:SECRET]$3",
    gate: (source, lower) => hasSecretKeyName(source, lower) && source.includes("'"),
  },
  {
    pattern: /\b(PINCHTAB_TOKEN|ANTIGRAVITY_CSRF_TOKEN|x-codeium-csrf-token|AWS_SECRET_ACCESS_KEY)\s*([=:])\s*(?!["']|\\")([^\s,;}"']+)/gi,
    replace: (_m: string, name = "TOKEN", sep = "=") =>
      `${name}${sep}[REDACTED:${name.toUpperCase().replace(/-/g, "_")}]`,
    gate: hasSecretKeyName,
  },
  {
    pattern: /\b(Bearer)\s+[A-Za-z0-9._~+\/-]+=*/gi,
    replace: "$1 [REDACTED:BEARER]",
    gate: (_source, lower) => lower.includes("bearer"),
  },
  {
    pattern: /\b(Basic)\s+[A-Za-z0-9+\/_-]+=*/gi,
    replace: "$1 [REDACTED:BASIC]",
    gate: (_source, lower) => lower.includes("basic"),
  },
  // Bounded scheme avoids quadratic ReDoS on long non-credential prefixes.
  {
    pattern: /([a-zA-Z][a-zA-Z0-9+.-]{0,31}:\/\/)([^\s/:@?#]+):([^\s/@?#]+)@/g,
    replace: "$1[REDACTED:URL_CREDS]@",
    gate: (source) => source.includes("://"),
  },
  {
    pattern: /((?:[?&#;]|&amp;|\\u0026)(?:api_key|apikey|access_token|refresh_token|id_token|client_secret|auth_token|private_token)=)(?!\[REDACTED:)([^&#;,\s"'\\)>}\]]+)/gi,
    replace: "$1[REDACTED:QUERY_SECRET]",
    gate: hasQuerySecretKey,
  },
  {
    pattern: /((?:%3f|%26|%23|%3b)(?:api_key|apikey|access_token|refresh_token|id_token|client_secret|auth_token|private_token)%3d)(?!%5bREDACTED:|%255bREDACTED:|\[REDACTED:)((?:[^%&#;,\s"'\\)>}\]]|%(?!26|23|3b|2c|20|22|27|29|3e|7d|5d))+)/gi,
    replace: "$1[REDACTED:QUERY_SECRET]",
    gate: hasEncodedSecretParam(["%3f", "%26", "%23", "%3b"]),
  },
  {
    pattern: /((?:%253f|%2526|%2523|%253b)(?:api_key|apikey|access_token|refresh_token|id_token|client_secret|auth_token|private_token)%253d)(?!%255bREDACTED:|%5bREDACTED:|\[REDACTED:)((?:[^%&#;,\s"'\\)>}\]]|%(?!2526|2523|253b|252c|2520|2522|2527|2529|253e|257d|255d|26|23|3b|2c|20|22|27|29|3e|7d|5d))+)/gi,
    replace: "$1[REDACTED:QUERY_SECRET]",
    gate: hasEncodedSecretParam(["%253f", "%2526", "%2523", "%253b"]),
  },
];

/** Pure, stateless, strict O(n) redaction for secrets, tokens, credentials, and private keys. */
export function redactSecrets(text: string): string {
  const source = String(text ?? "");
  if (!source) return source;
  const lower = source.toLowerCase();
  let result = source.includes("-----BEGIN ") ? redactPemBlocks(source) : source;
  for (const rule of SECRET_PATTERNS) {
    if (rule.gate && !rule.gate(source, lower)) continue;
    result = result.replace(rule.pattern, rule.replace as any);
  }
  return result;
}
