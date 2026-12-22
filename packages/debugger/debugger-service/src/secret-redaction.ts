/**
 * Single-pass, zero-backtracking secret redactor for pi-telemetry lines.
 *
 * Relation to core-model's #98 `redact-secrets.ts`: that module is the broader repository-wide
 * policy redactor; this module implements the stricter pi-telemetry pattern set (`sk-*`,
 * `ghp_*`/`github_pat_*`, `AIza*`, `Bearer <token>`, `x-api-key`, PEM blocks, plus AWS/Slack/
 * Atlassian/JWT shapes) as one linear indexOf/startsWith scan so adversarial 64 KiB inputs stay
 * well under 1 ms with zero regex backtracking.
 */

export const REDACTED_PEM_KEY = "[REDACTED:PEM_KEY]";
export const REDACTED_BEARER = "[REDACTED:BEARER]";
export const REDACTED_BASIC = "[REDACTED:BASIC]";
export const REDACTED_X_API_KEY = "[REDACTED:X_API_KEY]";
export const REDACTED_API_KEY = "[REDACTED:API_KEY]";
export const REDACTED_GITHUB_TOKEN = "[REDACTED:GITHUB_TOKEN]";
export const REDACTED_GOOGLE_KEY = "[REDACTED:GOOGLE_KEY]";
export const REDACTED_AWS_KEY = "[REDACTED:AWS_KEY]";
export const REDACTED_SLACK_TOKEN = "[REDACTED:SLACK_TOKEN]";
export const REDACTED_ATLASSIAN_TOKEN = "[REDACTED:ATLASSIAN_TOKEN]";
export const REDACTED_JWT = "[REDACTED:JWT]";

function isWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isTokenChar(code: number): boolean {
  return isWordChar(code) || code === 45;
}

function isAuthTokenChar(code: number): boolean {
  return isWordChar(code) || code === 45 || code === 46 || code === 43 || code === 47 || code === 61 || code === 126;
}

function isBoundaryBefore(source: string, index: number): boolean {
  if (index <= 0) return true;
  return !isWordChar(source.charCodeAt(index - 1));
}

function matchesCI(source: string, index: number, word: string): boolean {
  if (index + word.length > source.length) return false;
  for (let k = 0; k < word.length; k++) {
    let c = source.charCodeAt(index + k);
    if (c >= 65 && c <= 90) c += 32;
    const w = word.charCodeAt(k);
    if (c !== w) return false;
  }
  return true;
}

function scanWordToken(source: string, from: number): number {
  let i = from;
  while (i < source.length && isTokenChar(source.charCodeAt(i))) i++;
  return i;
}

function scanWordChars(source: string, from: number): number {
  let i = from;
  while (i < source.length && isWordChar(source.charCodeAt(i))) i++;
  return i;
}

function scanAuthToken(source: string, from: number): number {
  let i = from;
  while (i < source.length && isAuthTokenChar(source.charCodeAt(i))) i++;
  return i;
}

function scanUpperDigit(source: string, from: number): number {
  let i = from;
  while (i < source.length) {
    const c = source.charCodeAt(i);
    if (!(isDigit(c) || (c >= 65 && c <= 90))) break;
    i++;
  }
  return i;
}

function scanAtlassianToken(source: string, from: number): number {
  let i = from;
  while (i < source.length) {
    const c = source.charCodeAt(i);
    if (!(isWordChar(c) || c === 61 || c === 45)) break;
    i++;
  }
  return i;
}

function scanPemBlock(source: string, start: number): { end: number } | null {
  if (!source.startsWith("-----BEGIN ", start)) return null;
  const labelStart = start + "-----BEGIN ".length;
  const close = source.indexOf("-----", labelStart);
  if (close === -1 || close - labelStart > 60) return null;
  const label = source.slice(labelStart, close);
  const keySuffix = "PRIVATE KEY";
  if (!label.endsWith(keySuffix)) return null;
  for (let i = 0; i < label.length - keySuffix.length; i++) {
    const c = label.charCodeAt(i);
    if (!((c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 32)) return null;
  }
  const endMarker = `-----END ${label}-----`;
  const endIdx = source.indexOf(endMarker, close + 5);
  return { end: endIdx === -1 ? source.length : endIdx + endMarker.length };
}

function scanXApiKeyValue(source: string, keyIndex: number): { valueStart: number; valueEnd: number } | null {
  const n = source.length;
  let i = keyIndex + "x-api-key".length;
  while (i < n && (source.charCodeAt(i) === 32 || source.charCodeAt(i) === 9)) i++;
  if (i < n && (source[i] === '"' || source[i] === "'")) i++;
  while (i < n && (source.charCodeAt(i) === 32 || source.charCodeAt(i) === 9)) i++;
  if (i >= n || (source[i] !== ":" && source[i] !== "=")) return null;
  i++;
  while (i < n && (source.charCodeAt(i) === 32 || source.charCodeAt(i) === 9)) i++;
  if (i >= n) return null;
  const quote = source[i] === '"' || source[i] === "'" ? source[i]! : "";
  if (quote) i++;
  const valueStart = i;
  if (valueStart >= n) return null;
  if (source.startsWith("[REDACTED", valueStart)) return null;
  if (quote) {
    while (i < n) {
      const ch = source[i]!;
      if (ch === "\\" && i + 1 < n) {
        i += 2;
        continue;
      }
      if (ch === quote) break;
      i++;
    }
    return i > valueStart ? { valueStart, valueEnd: i } : null;
  }
  while (i < n) {
    const code = source.charCodeAt(i);
    if (
      code <= 32 ||
      code === 44 ||
      code === 59 ||
      code === 34 ||
      code === 39 ||
      code === 125 ||
      code === 93 ||
      code === 41
    ) {
      break;
    }
    i++;
  }
  return i > valueStart ? { valueStart, valueEnd: i } : null;
}

function scanJwt(source: string, start: number): { end: number; scannedEnd: number } {
  const n = source.length;
  const dot1 = source.indexOf(".", start + 10);
  if (dot1 === -1) return { end: -1, scannedEnd: n };
  if (dot1 - start < 10) return { end: -1, scannedEnd: Math.max(start + 1, dot1) };
  for (let i = start + 3; i < dot1; i++) {
    const c = source.charCodeAt(i);
    if (c === 46 || !isAuthTokenChar(c)) return { end: -1, scannedEnd: Math.max(start + 1, i) };
  }
  if (!source.startsWith("eyJ", dot1 + 1)) return { end: -1, scannedEnd: dot1 + 1 };
  const seg2Start = dot1 + 1;
  const dot2 = source.indexOf(".", seg2Start + 10);
  if (dot2 === -1) return { end: -1, scannedEnd: n };
  if (dot2 - seg2Start < 10) return { end: -1, scannedEnd: Math.max(seg2Start + 1, dot2) };
  for (let i = seg2Start + 3; i < dot2; i++) {
    const c = source.charCodeAt(i);
    if (c === 46 || !isAuthTokenChar(c)) return { end: -1, scannedEnd: Math.max(seg2Start + 1, i) };
  }
  const seg3Start = dot2 + 1;
  let k = seg3Start;
  while (k < n) {
    const c = source.charCodeAt(k);
    if (c === 46 || !isAuthTokenChar(c)) break;
    k += 1;
  }
  if (k - seg3Start < 10) return { end: -1, scannedEnd: Math.max(k, seg3Start + 1) };
  return { end: k, scannedEnd: k };
}

export function redactTelemetrySecrets(input: string): string {
  const source = String(input ?? "");
  const n = source.length;
  if (n === 0) return source;
  let out = "";
  let last = 0;
  let i = 0;

  while (i < n) {
    const code = source.charCodeAt(i);

    if (code === 45 && source.startsWith("-----BEGIN ", i)) {
      const pem = scanPemBlock(source, i);
      if (pem) {
        out += source.slice(last, i) + REDACTED_PEM_KEY;
        i = pem.end;
        last = i;
        continue;
      }
    }

    if ((code === 66 || code === 98) && isBoundaryBefore(source, i)) {
      const nextCode = source.charCodeAt(i + 1) | 32;
      const word =
        nextCode === 101
          ? matchesCI(source, i, "bearer")
            ? "bearer"
            : null
          : nextCode === 97
          ? matchesCI(source, i, "basic")
            ? "basic"
            : null
          : null;
      if (word) {
        let j = i + word.length;
        let hadSpace = false;
        while (j < n && (source.charCodeAt(j) === 32 || source.charCodeAt(j) === 9)) {
          hadSpace = true;
          j++;
        }
        if (hadSpace && j < n && source[j] !== "[") {
          const tokenEnd = scanAuthToken(source, j);
          if (tokenEnd > j) {
            const replacement = word === "bearer" ? REDACTED_BEARER : REDACTED_BASIC;
            out += source.slice(last, i) + `${source.slice(i, i + word.length)} ${replacement}`;
            i = tokenEnd;
            last = i;
            continue;
          }
        }
      }
    }

    if (
      (code === 120 || code === 88) &&
      source.charCodeAt(i + 1) === 45 &&
      matchesCI(source, i, "x-api-key") &&
      isBoundaryBefore(source, i)
    ) {
      const value = scanXApiKeyValue(source, i);
      if (value) {
        out += source.slice(last, value.valueStart) + REDACTED_X_API_KEY;
        i = value.valueEnd;
        last = i;
        continue;
      }
    }

    if (
      code === 115 &&
      source.charCodeAt(i + 1) === 107 &&
      source.charCodeAt(i + 2) === 45 &&
      isBoundaryBefore(source, i)
    ) {
      const end = scanWordToken(source, i + 3);
      if (end - (i + 3) >= 10) {
        out += source.slice(last, i) + REDACTED_API_KEY;
        i = end;
        last = i;
        continue;
      }
    }

    if (code === 103 && isBoundaryBefore(source, i)) {
      const nextCode = source.charCodeAt(i + 1);
      let prefixLen = 0;
      if (nextCode === 105 && source.startsWith("github_pat_", i)) prefixLen = "github_pat_".length;
      else if (
        nextCode === 104 &&
        (source.startsWith("ghp_", i) ||
          source.startsWith("gho_", i) ||
          source.startsWith("ghu_", i) ||
          source.startsWith("ghs_", i) ||
          source.startsWith("ghr_", i))
      ) {
        prefixLen = 4;
      }
      if (prefixLen > 0) {
        const end = scanWordChars(source, i + prefixLen);
        if (end - (i + prefixLen) >= 12) {
          out += source.slice(last, i) + REDACTED_GITHUB_TOKEN;
          i = end;
          last = i;
          continue;
        }
      }
    }

    if (code === 65 && isBoundaryBefore(source, i)) {
      const nextCode = source.charCodeAt(i + 1);
      if (nextCode === 73 && source.startsWith("AIza", i)) {
        const end = scanWordToken(source, i + 4);
        if (end - (i + 4) >= 16) {
          out += source.slice(last, i) + REDACTED_GOOGLE_KEY;
          i = end;
          last = i;
          continue;
        }
      } else if ((nextCode === 75 || nextCode === 83) && (source.startsWith("AKIA", i) || source.startsWith("ASIA", i))) {
        const end = scanUpperDigit(source, i + 4);
        if (end - (i + 4) === 16) {
          out += source.slice(last, i) + REDACTED_AWS_KEY;
          i = end;
          last = i;
          continue;
        }
      } else if (nextCode === 84 && source.startsWith("ATATT3x", i)) {
        const end = scanAtlassianToken(source, i + 7);
        if (end - (i + 7) >= 20) {
          out += source.slice(last, i) + REDACTED_ATLASSIAN_TOKEN;
          i = end;
          last = i;
          continue;
        }
      }
    }

    if (
      code === 120 &&
      source.charCodeAt(i + 1) === 111 &&
      source.charCodeAt(i + 2) === 120 &&
      isBoundaryBefore(source, i)
    ) {
      const flavor = source[i + 3];
      if (flavor && "baprs".includes(flavor) && source[i + 4] === "-") {
        const end = scanWordToken(source, i + 5);
        if (end - (i + 5) >= 10) {
          out += source.slice(last, i) + REDACTED_SLACK_TOKEN;
          i = end;
          last = i;
          continue;
        }
      }
    }

    if (
      code === 101 &&
      source.charCodeAt(i + 1) === 121 &&
      source.charCodeAt(i + 2) === 74 &&
      isBoundaryBefore(source, i)
    ) {
      const jwt = scanJwt(source, i);
      if (jwt && jwt.end > i) {
        out += source.slice(last, i) + REDACTED_JWT;
        i = jwt.end;
        last = i;
        continue;
      }
      if (jwt && jwt.scannedEnd > i + 1) {
        i = jwt.scannedEnd;
        continue;
      }
    }

    i += 1;
  }

  if (last === 0) return source;
  if (last < n) out += source.slice(last);
  return out;
}

export const redactSecrets = redactTelemetrySecrets;
export const redactSecretsForTelemetry = redactTelemetrySecrets;

export function containsSecret(input: string): boolean {
  const source = String(input ?? "");
  return redactTelemetrySecrets(source) !== source;
}
