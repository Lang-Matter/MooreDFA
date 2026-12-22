/**
 * Minimal comment/formatting-preserving TOML section merger.
 *
 * Supports setting scalar keys inside named sections such as `[features]` and
 * `[plugins."name@marketplace"]`. Unrelated sections, keys, comments, indentation, and line endings
 * are preserved, and repeated merges are idempotent.
 */
export type TomlScalar = string | number | boolean;

export interface TomlKeyPatch {
  /** Section header without brackets, e.g. "features" or 'plugins."p@m"'. */
  readonly section: string;
  readonly key: string;
  readonly value: TomlScalar;
}

export class TomlMergeError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "TomlMergeError";
  }
}

const SECTION_REGEX = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/;
const KEY_REGEX = /^(\s*)(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*=\s*(.*)$/;

function normalizeSectionName(name: string): string {
  return name.trim().replace(/\s+/g, "");
}

function formatTomlValue(value: TomlScalar): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TomlMergeError(`Cannot encode non-finite TOML number: ${value}`);
    return String(value);
  }
  return JSON.stringify(value);
}

function findSectionBounds(lines: readonly string[], sectionName: string): { start: number; end: number } | null {
  const want = normalizeSectionName(sectionName);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const match = SECTION_REGEX.exec(lines[i] ?? "");
    if (!match) continue;
    if (start !== -1) {
      return { start, end: i };
    }
    if (normalizeSectionName(match[1] ?? "") === want) {
      start = i;
    }
  }
  return start === -1 ? null : { start, end: lines.length };
}

function findKeyBounds(lines: readonly string[], section: { start: number; end: number }, key: string) {
  for (let i = section.start + 1; i < section.end; i++) {
    const line = lines[i] ?? "";
    if (line.trim().startsWith("#")) continue;
    const match = KEY_REGEX.exec(line);
    if (!match) continue;
    const foundKey = match[2] ?? match[3] ?? match[4] ?? "";
    if (foundKey === key) {
      return { index: i, indent: match[1] ?? "" };
    }
  }
  return null;
}

export function mergeTomlSections(text: string, patches: readonly TomlKeyPatch[]): string {
  const hadTrailingNewline = text.length === 0 ? true : /\r?\n$/.test(text);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.length === 0 ? [] : text.split(/\r?\n/);
  if (hadTrailingNewline && lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  for (const patch of patches) {
    if (typeof patch.section !== "string" || patch.section.trim() === "") {
      throw new TomlMergeError("TOML patch section must be non-empty");
    }
    if (typeof patch.key !== "string" || patch.key.trim() === "") {
      throw new TomlMergeError("TOML patch key must be non-empty");
    }
    const formatted = formatTomlValue(patch.value);
    const bounds = findSectionBounds(lines, patch.section);
    if (!bounds) {
      if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
      lines.push(`[${patch.section.trim()}]`);
      lines.push(`${patch.key} = ${formatted}`);
      continue;
    }
    const existing = findKeyBounds(lines, bounds, patch.key);
    if (existing) {
      lines[existing.index] = `${existing.indent}${patch.key} = ${formatted}`;
      continue;
    }
    let insertAt = bounds.end;
    while (insertAt > bounds.start + 1 && (lines[insertAt - 1] ?? "").trim() === "") {
      insertAt -= 1;
    }
    lines.splice(insertAt, 0, `${patch.key} = ${formatted}`);
  }

  const joined = lines.join(newline);
  return hadTrailingNewline ? `${joined}${newline}` : joined;
}
