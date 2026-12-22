import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "../../core-model/src/redact-secrets.ts";

export { redactSecrets };

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// OpenCode v2 session IDs: `ses_` followed by a base62-ish body (observed length 26). No path separators or dots.
const OPENCODE_SESSION_ID_REGEX = /^ses_[A-Za-z0-9]{16,64}$/;
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:[\\/]/;
const WINDOWS_DRIVE_SEGMENT = /^[a-zA-Z]:$/;
const EXTENDED_WIN_DRIVE_PREFIX = /^\\\\\?\\[a-zA-Z]:[\\/]/;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const ISO_TIMESTAMP_REGEX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/;
const MAX_ISO_CHARS = 64;
const NTFS_RESERVED_REGEX = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i;
const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);


export class SecurityError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "SecurityError";
    this.code = code;
  }
}

export function isValidUuid(id: unknown): id is string {
  return typeof id === "string" && UUID_REGEX.test(id);
}

/** True for OpenCode v2 session IDs (`ses_<base62>`), e.g. `ses_d70436f28ffeQDlhxv81Fbyfmo`. */
export function isValidOpencodeSessionId(id: unknown): id is string {
  return typeof id === "string" && OPENCODE_SESSION_ID_REGEX.test(id);
}

/**
 * Session/conversation/scope identifiers accepted by the server: legacy Antigravity UUIDs and
 * OpenCode v2 `ses_...` IDs. Keeps `isValidUuid` strict for UUID-only call sites (Antigravity fixtures).
 */
export function isValidSessionId(id: unknown): id is string {
  return isValidUuid(id) || isValidOpencodeSessionId(id);
}

export const SESSION_ID_REGEX_SOURCE = `(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|ses_[A-Za-z0-9]{16,64})`;

export function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_ISO_CHARS || CONTROL_CHAR_REGEX.test(value)) {
    return false;
  }
  const m = ISO_TIMESTAMP_REGEX.exec(value);
  if (!m) {
    return false;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  if (m[7] !== undefined && m[8] !== undefined) {
    const offH = Number(m[7]);
    const offM = Number(m[8]);
    if (offH > 23 || offM > 59) {
      return false;
    }
  }
  // Calendar rollover check (rejects 2026-02-30, 2026-04-31, etc.)
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

export function isUnsafeObjectKey(key: string): boolean {
  return UNSAFE_OBJECT_KEYS.has(key);
}

export function safeJsonParse<T = unknown>(raw: string): T {
  return JSON.parse(raw, (key: string, value: unknown) => {
    if (isUnsafeObjectKey(key)) {
      throw new SecurityError("UNSAFE_JSON_KEY", `Rejected unsafe JSON object key: ${key}`);
    }
    return value;
  }) as T;
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function safeUnquoteJsonArg(val: unknown): string | undefined {
  if (typeof val !== "string") {
    return undefined;
  }
  let current = val;
  const trimmed = val.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = safeJsonParse<unknown>(trimmed);
      if (typeof parsed === "string") {
        current = parsed;
      }
    } catch {
      current = trimmed;
    }
  }
  return current.replace(/[\x00-\x1f\x7f]/g, "");
}

export function safeParseJsonStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.filter((item): item is string => typeof item === "string");
  }
  if (typeof val !== "string") {
    return [];
  }
  const trimmed = val.trim();
  if (!trimmed.startsWith("[")) {
    return [];
  }
  try {
    const parsed = safeJsonParse<unknown>(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    return [];
  }
  return [];
}

/**
 * Strip Win32 extended-length drive prefix `\\?\C:\...` -> `C:\...`.
 * Leaves `\\?\UNC\...` and normal UNC paths untouched so they continue to be rejected.
 */
export function stripExtendedLengthPrefix(p: string): string {
  if (EXTENDED_WIN_DRIVE_PREFIX.test(p)) {
    return p.slice(4);
  }
  return p;
}

export function toFileUri(absPath: string): string {
  if (typeof absPath !== "string" || absPath.length === 0 || CONTROL_CHAR_REGEX.test(absPath)) {
    throw new SecurityError("INVALID_PATH", "Cannot convert empty or control-character path to file URI");
  }
  const stripped = stripExtendedLengthPrefix(absPath);
  const forward = stripped.replace(/\\/g, "/");
  if (forward.startsWith("//")) {
    throw new SecurityError("UNC_PATH_REJECTED", "UNC paths are not permitted for local file URIs");
  }
  const isWinAbs = /^[a-zA-Z]:\//.test(forward);
  const isPosixAbs = forward.startsWith("/");
  if (!isWinAbs && !isPosixAbs) {
    throw new SecurityError("RELATIVE_PATH_REJECTED", "toFileUri requires an absolute path");
  }

  // Reject traversal segments (raw or percent-encoded)
  const rawParts = forward.split("/");
  for (const seg of rawParts) {
    const lower = seg.toLowerCase();
    if (seg === ".." || lower === "%2e%2e" || lower === "..%2f" || lower === "%2e." || lower === ".%2e") {
      throw new SecurityError("TRAVERSAL_REJECTED", "Parent directory traversal rejected in file URI");
    }
  }

  // Preserve Windows drive root trailing slash (`C:\` -> `file:///C:/`)
  if (/^[a-zA-Z]:\/?$/.test(forward)) {
    return `file:///${forward.slice(0, 2)}/`;
  }

  const segments = forward.split("/").filter((seg, idx) => seg.length > 0 || idx === 0);
  const encoded = segments.map((seg, idx) => {
    if (idx === 0 && seg === "") {
      return "";
    }
    if (idx === 0 && WINDOWS_DRIVE_SEGMENT.test(seg)) {
      return seg;
    }
    return encodeURIComponent(seg);
  });
  const joined = encoded.join("/");
  if (WINDOWS_DRIVE_SEGMENT.test(segments[0] ?? "")) {
    return `file:///${joined}`;
  }
  return joined.startsWith("/") ? `file://${joined}` : `file:///${joined}`;
}

function realpathCanonical(targetPath: string): string {
  const realpathFn = fs.realpathSync.native ?? fs.realpathSync;
  return stripExtendedLengthPrefix(realpathFn(targetPath));
}

function isUncOrDevicePath(p: string): boolean {
  const stripped = stripExtendedLengthPrefix(p);
  return stripped.startsWith("\\\\") || stripped.startsWith("//");
}

export function hasUnsafeWindowsSyntax(rawPath: string): string | null {
  const stripped = stripExtendedLengthPrefix(rawPath);
  if (isUncOrDevicePath(stripped)) {
    return "UNC or device path is not permitted";
  }
  // Reject drive-relative `C:` (length 2 without separator) and Alternate Data Streams
  const colonIdx = stripped.indexOf(":");
  if (colonIdx !== -1) {
    const isDriveSpec =
      colonIdx === 1 &&
      /^[a-zA-Z]$/.test(stripped[0] ?? "") &&
      stripped.length >= 3 &&
      (stripped[2] === "\\" || stripped[2] === "/");
    if (!isDriveSpec || stripped.indexOf(":", colonIdx + 1) !== -1) {
      return "Unexpected colon / alternate data stream or drive-relative syntax rejected";
    }
  }
  const withoutDrive = WINDOWS_DRIVE_PREFIX.test(stripped) ? stripped.slice(3) : stripped;
  const parts = withoutDrive.split(/[\\/]+/);
  for (const part of parts) {
    if (part.length === 0 || part === ".") {
      continue;
    }
    if (part === "..") {
      return "Parent directory traversal ('..') is not permitted";
    }
    const base = part.split(".")[0]?.trim() ?? "";
    if (NTFS_RESERVED_REGEX.test(base)) {
      return `NTFS reserved device name rejected: ${part}`;
    }
  }
  return null;
}

function normalizeForComparison(absPath: string): { readonly key: string; readonly sep: string } {
  const stripped = stripExtendedLengthPrefix(absPath);
  const looksWindows = process.platform === "win32" || WINDOWS_DRIVE_PREFIX.test(stripped);
  if (looksWindows) {
    const unified = stripped.replace(/\//g, "\\").replace(/\\+$/, "");
    const key = /^[a-zA-Z]:$/.test(unified) ? `${unified}\\`.toLowerCase() : unified.toLowerCase();
    return { key, sep: "\\" };
  }
  const unified = stripped.replace(/\/+$/, "");
  return { key: unified.length === 0 ? "/" : unified, sep: "/" };
}

export function resolveExistingOrAncestor(resolvedPath: string): string {
  const stripped = stripExtendedLengthPrefix(resolvedPath);
  try {
    return realpathCanonical(stripped);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw new SecurityError("REALPATH_FAILED", `Failed to canonicalize path: ${stripped}`);
    }
  }

  // Reject dangling symlinks directly at the leaf
  try {
    const lstat = fs.lstatSync(stripped);
    if (lstat.isSymbolicLink()) {
      throw new SecurityError("DANGLING_SYMLINK", `Dangling symlink rejected: ${stripped}`);
    }
  } catch (error) {
    if (error instanceof SecurityError) {
      throw error;
    }
  }

  const tail: string[] = [];
  let current = stripped;
  while (true) {
    const parent = path.dirname(current);
    if (parent === current) {
      throw new SecurityError("ROOT_MISSING", `No existing canonical ancestor for path: ${stripped}`);
    }
    tail.unshift(path.basename(current));
    current = parent;
    try {
      const canonicalAncestor = realpathCanonical(current);
      if (isUncOrDevicePath(canonicalAncestor)) {
        throw new SecurityError("UNC_ESCAPE", "Canonical ancestor resolved to a UNC or device path");
      }
      return path.join(canonicalAncestor, ...tail);
    } catch (error) {
      if (error instanceof SecurityError) {
        throw error;
      }
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        throw new SecurityError("REALPATH_FAILED", `Failed to canonicalize ancestor: ${current}`);
      }
      try {
        if (fs.lstatSync(current).isSymbolicLink()) {
          throw new SecurityError("DANGLING_SYMLINK", `Dangling symlink ancestor rejected: ${current}`);
        }
      } catch (lstatError) {
        if (lstatError instanceof SecurityError) {
          throw lstatError;
        }
      }
    }
  }
}

export function assertContainedPath(candidatePath: string, allowedRoots: readonly string[]): string {
  if (typeof candidatePath !== "string" || candidatePath.trim().length === 0) {
    throw new SecurityError("INVALID_PATH", "Candidate path must be a non-empty string");
  }
  if (CONTROL_CHAR_REGEX.test(candidatePath)) {
    throw new SecurityError("INVALID_PATH", "Candidate path contains null byte or control character");
  }
  const syntaxIssue = hasUnsafeWindowsSyntax(candidatePath);
  if (syntaxIssue !== null) {
    throw new SecurityError("UNSAFE_PATH", syntaxIssue);
  }
  if (allowedRoots.length === 0) {
    throw new SecurityError("NO_ALLOWED_ROOTS", "At least one allowed root is required");
  }

  const canonicalRoots: string[] = [];
  for (const root of allowedRoots) {
    if (typeof root !== "string" || root.trim().length === 0 || CONTROL_CHAR_REGEX.test(root)) {
      continue;
    }
    if (isUncOrDevicePath(root)) {
      continue;
    }
    try {
      const realRoot = realpathCanonical(path.resolve(stripExtendedLengthPrefix(root)));
      if (!isUncOrDevicePath(realRoot)) {
        canonicalRoots.push(realRoot);
      }
    } catch {
      // Missing optional allowed roots are skipped; fail closed if none exist.
    }
  }

  if (canonicalRoots.length === 0) {
    throw new SecurityError("NO_EXISTING_ROOTS", "No allowed root exists on disk");
  }

  const resolvedCandidate = path.resolve(stripExtendedLengthPrefix(candidatePath));
  const canonicalCandidate = resolveExistingOrAncestor(resolvedCandidate);
  if (isUncOrDevicePath(canonicalCandidate)) {
    throw new SecurityError("UNC_ESCAPE", "Canonical path resolved to a UNC or device path");
  }

  const candidateNorm = normalizeForComparison(canonicalCandidate);
  for (const root of canonicalRoots) {
    const rootNorm = normalizeForComparison(root);
    const rootWithSep = rootNorm.key.endsWith(rootNorm.sep) ? rootNorm.key : `${rootNorm.key}${rootNorm.sep}`;
    if (candidateNorm.key === rootNorm.key || candidateNorm.key.startsWith(rootWithSep)) {
      return canonicalCandidate;
    }
  }

  throw new SecurityError("PATH_OUTSIDE_ROOT", `Path escapes allowed roots: ${canonicalCandidate}`);
}
