/**
 * Path containment and allowlist checks for provisioning writes.
 *
 * Rejects lexical escapes (`../`, prefix-sibling paths such as `/root-evil`), absolute paths outside
 * the allowlisted roots, NUL bytes, unsafe Windows relative paths, and symlink escapes.
 */
import fs from "node:fs";
import path from "node:path";

export class PathAllowlistError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "PathAllowlistError";
    this.code = code;
  }
}

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function nearestExistingPath(value: string): string {
  let current = path.resolve(value);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

/** Resolve a path to its real location, resolving the nearest existing ancestor for new files. */
export function resolveRealPath(value: string): string {
  const absolute = path.resolve(value);
  try {
    return fs.realpathSync.native(absolute);
  } catch {
    // Fall through to realpath of nearest existing ancestor.
  }
  const ancestor = nearestExistingPath(absolute);
  try {
    const realAncestor = fs.realpathSync.native(ancestor);
    const rel = path.relative(ancestor, absolute);
    return path.resolve(realAncestor, rel);
  } catch {
    return absolute;
  }
}

/** Lexical containment check (does not resolve symlinks). */
export function isPathWithin(root: string, candidate: string): boolean {
  const rel = path.relative(normalizeForCompare(root), normalizeForCompare(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function isAllowedPath(candidate: string, allowedRoots: readonly string[]): boolean {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.includes("\0")) return false;
  if (allowedRoots.length === 0) return false;
  const baseRoot = allowedRoots[0]!;
  const resolvedCandidate = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(baseRoot, candidate);
  const realCandidate = resolveRealPath(resolvedCandidate);
  for (const root of allowedRoots) {
    const resolvedRoot = path.resolve(root);
    if (!isPathWithin(resolvedRoot, resolvedCandidate)) continue;
    const realRoot = resolveRealPath(resolvedRoot);
    if (isPathWithin(realRoot, realCandidate)) return true;
  }
  return false;
}

/**
 * Assert that `candidate` resolves inside one of `allowedRoots`.
 * Relative candidates are resolved against the first allowed root.
 */
export function assertAllowedPath(
  candidate: string,
  allowedRoots: readonly string[],
  options: { readonly label?: string } = {},
): string {
  if (allowedRoots.length === 0) {
    throw new PathAllowlistError("EMPTY_ALLOWLIST", `${options.label ?? "Path"} allowlist is empty`);
  }
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.includes("\0")) {
    throw new PathAllowlistError("INVALID_PATH", `${options.label ?? "Path"} is empty or contains a NUL byte`);
  }
  const baseRoot = path.resolve(allowedRoots[0]!);
  const resolved = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(baseRoot, candidate);
  if (!isAllowedPath(resolved, allowedRoots)) {
    throw new PathAllowlistError(
      "PATH_OUTSIDE_ALLOWLIST",
      `${options.label ?? "Path"} ${JSON.stringify(resolved)} is outside the allowed roots`,
    );
  }
  return resolved;
}

/** Validate a relative path intended to be joined under a staging/target directory. */
export function assertSafeRelativePath(relativePath: string): string {
  if (typeof relativePath !== "string" || relativePath.length === 0 || relativePath.includes("\0")) {
    throw new PathAllowlistError("INVALID_RELATIVE_PATH", "Relative path is empty or contains a NUL byte");
  }
  if (path.isAbsolute(relativePath) || /^[A-Za-z]:[\\/]/.test(relativePath) || relativePath.startsWith("\\")) {
    throw new PathAllowlistError("ABSOLUTE_PATH", `Expected a relative path, got ${JSON.stringify(relativePath)}`);
  }
  const normalized = relativePath.replace(/\\/g, "/");
  if (normalized.split("/").some((segment) => segment === "..")) {
    throw new PathAllowlistError("PARENT_TRAVERSAL", `Relative path escapes its root: ${JSON.stringify(relativePath)}`);
  }
  if (normalized === "." || normalized === "./" || normalized === "") {
    throw new PathAllowlistError("INVALID_RELATIVE_PATH", `Relative path must name an entry: ${JSON.stringify(relativePath)}`);
  }
  return normalized.replace(/^\.\//, "");
}
