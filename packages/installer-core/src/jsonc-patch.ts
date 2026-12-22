/**
 * Minimal JSONC (JSON with comments + trailing commas) parser and surgical text patcher.
 *
 * Used by scripts/install-opencode.ts so `opencode.json` / `opencode.jsonc` edits preserve unrelated keys,
 * comments, formatting, and line endings without any third-party dependency.
 */

export class JsoncParseError extends Error {
  public readonly offset: number;
  public constructor(message: string, offset: number) {
    super(`${message} at offset ${offset}`);
    this.name = "JsoncParseError";
    this.offset = offset;
  }
}

interface BaseNode {
  readonly start: number;
  readonly end: number;
}

export interface JsoncObjectNode extends BaseNode {
  readonly type: "object";
  readonly properties: JsoncProperty[];
}

export interface JsoncArrayNode extends BaseNode {
  readonly type: "array";
  readonly items: JsoncNode[];
}

export interface JsoncScalarNode extends BaseNode {
  readonly type: "string" | "number" | "boolean" | "null";
  readonly value: unknown;
}

export type JsoncNode = JsoncObjectNode | JsoncArrayNode | JsoncScalarNode;

export interface JsoncProperty {
  readonly key: string;
  readonly keyStart: number;
  readonly start: number;
  readonly value: JsoncNode;
  readonly comma?: number;
  readonly end: number;
}

class Parser {
  private pos = 0;
  public constructor(private readonly text: string) {}

  public parseDocument(): JsoncNode {
    this.skipTrivia();
    if (this.pos >= this.text.length) {
      throw new JsoncParseError("Empty JSONC document", this.pos);
    }
    const root = this.parseValue();
    this.skipTrivia();
    if (this.pos < this.text.length) {
      throw new JsoncParseError("Unexpected trailing content", this.pos);
    }
    return root;
  }

  private skipTrivia(): void {
    const text = this.text;
    while (this.pos < text.length) {
      const ch = text[this.pos];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\uFEFF") {
        this.pos++;
        continue;
      }
      if (ch === "/" && text[this.pos + 1] === "/") {
        this.pos += 2;
        while (this.pos < text.length && text[this.pos] !== "\n" && text[this.pos] !== "\r") {
          this.pos++;
        }
        continue;
      }
      if (ch === "/" && text[this.pos + 1] === "*") {
        const endIdx = text.indexOf("*/", this.pos + 2);
        if (endIdx === -1) {
          throw new JsoncParseError("Unterminated block comment", this.pos);
        }
        this.pos = endIdx + 2;
        continue;
      }
      break;
    }
  }

  private parseValue(): JsoncNode {
    this.skipTrivia();
    const ch = this.text[this.pos];
    if (ch === "{") return this.parseObject();
    if (ch === "[") return this.parseArray();
    if (ch === '"') return this.parseString();
    if (ch === "t" && this.text.startsWith("true", this.pos)) {
      const start = this.pos;
      this.pos += 4;
      return { type: "boolean", value: true, start, end: this.pos };
    }
    if (ch === "f" && this.text.startsWith("false", this.pos)) {
      const start = this.pos;
      this.pos += 5;
      return { type: "boolean", value: false, start, end: this.pos };
    }
    if (ch === "n" && this.text.startsWith("null", this.pos)) {
      const start = this.pos;
      this.pos += 4;
      return { type: "null", value: null, start, end: this.pos };
    }
    if (ch === "-" || (ch !== undefined && ch >= "0" && ch <= "9")) {
      return this.parseNumber();
    }
    throw new JsoncParseError(`Unexpected token ${JSON.stringify(ch ?? "<eof>")}`, this.pos);
  }

  private parseString(): JsoncScalarNode {
    const start = this.pos;
    const text = this.text;
    this.pos++; // opening quote
    let escaped = false;
    while (this.pos < text.length) {
      const ch = text[this.pos];
      if (escaped) {
        escaped = false;
        this.pos++;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        this.pos++;
        continue;
      }
      if (ch === '"') {
        this.pos++;
        const raw = text.slice(start, this.pos);
        let value: unknown;
        try {
          value = JSON.parse(raw);
        } catch {
          throw new JsoncParseError("Invalid string literal", start);
        }
        return { type: "string", value, start, end: this.pos };
      }
      if (ch === "\n" || ch === "\r") {
        throw new JsoncParseError("Unterminated string literal", start);
      }
      this.pos++;
    }
    throw new JsoncParseError("Unterminated string literal", start);
  }

  private parseNumber(): JsoncScalarNode {
    const start = this.pos;
    const slice = this.text.slice(start);
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(slice);
    if (!match) {
      throw new JsoncParseError("Invalid number", start);
    }
    this.pos += match[0].length;
    return { type: "number", value: Number(match[0]), start, end: this.pos };
  }

  private parseObject(): JsoncObjectNode {
    const start = this.pos;
    this.pos++; // {
    const properties: JsoncProperty[] = [];
    this.skipTrivia();
    if (this.text[this.pos] === "}") {
      this.pos++;
      return { type: "object", properties, start, end: this.pos };
    }
    while (true) {
      this.skipTrivia();
      const keyStart = this.pos;
      if (this.text[this.pos] !== '"') {
        throw new JsoncParseError("Expected object key string", this.pos);
      }
      const keyNode = this.parseString();
      const key = String(keyNode.value);
      this.skipTrivia();
      if (this.text[this.pos] !== ":") {
        throw new JsoncParseError("Expected ':' after object key", this.pos);
      }
      this.pos++;
      const value = this.parseValue();
      this.skipTrivia();
      let comma: number | undefined;
      if (this.text[this.pos] === ",") {
        comma = this.pos;
        this.pos++;
        this.skipTrivia();
        if (this.text[this.pos] === "}") {
          this.pos++;
          properties.push({
            key,
            keyStart,
            start: keyStart,
            value,
            comma,
            end: value.end,
          });
          return { type: "object", properties, start, end: this.pos };
        }
        properties.push({ key, keyStart, start: keyStart, value, comma, end: value.end });
        continue;
      }
      properties.push({ key, keyStart, start: keyStart, value, end: value.end });
      if (this.text[this.pos] !== "}") {
        throw new JsoncParseError("Expected ',' or '}' in object", this.pos);
      }
      this.pos++;
      return { type: "object", properties, start, end: this.pos };
    }
  }

  private parseArray(): JsoncArrayNode {
    const start = this.pos;
    this.pos++; // [
    const items: JsoncNode[] = [];
    this.skipTrivia();
    if (this.text[this.pos] === "]") {
      this.pos++;
      return { type: "array", items, start, end: this.pos };
    }
    while (true) {
      const value = this.parseValue();
      items.push(value);
      this.skipTrivia();
      if (this.text[this.pos] === ",") {
        this.pos++;
        this.skipTrivia();
        if (this.text[this.pos] === "]") {
          this.pos++;
          return { type: "array", items, start, end: this.pos };
        }
        continue;
      }
      if (this.text[this.pos] !== "]") {
        throw new JsoncParseError("Expected ',' or ']' in array", this.pos);
      }
      this.pos++;
      return { type: "array", items, start, end: this.pos };
    }
  }
}

export function parseJsonc(text: string): JsoncNode {
  return new Parser(text).parseDocument();
}

export function nodeToValue(node: JsoncNode): unknown {
  switch (node.type) {
    case "object": {
      const out: Record<string, unknown> = {};
      for (const prop of node.properties) {
        if (prop.key === "__proto__" || prop.key === "constructor" || prop.key === "prototype") {
          continue;
        }
        out[prop.key] = nodeToValue(prop.value);
      }
      return out;
    }
    case "array":
      return node.items.map((item) => nodeToValue(item));
    default:
      return node.value;
  }
}

/** Parse a JSONC document into a plain JS value. */
export function parseJsoncValue(text: string): unknown {
  return nodeToValue(parseJsonc(text));
}

function findProperty(obj: JsoncObjectNode, key: string): JsoncProperty | undefined {
  return obj.properties.find((prop) => prop.key === key);
}

function getNodeAtPath(root: JsoncNode, path: readonly string[]): JsoncNode | undefined {
  let current: JsoncNode | undefined = root;
  for (const segment of path) {
    if (!current || current.type !== "object") return undefined;
    current = findProperty(current, segment)?.value;
  }
  return current;
}

/** Get a value at a dotted key path, or undefined when missing. */
export function getJsoncValue(text: string, path: readonly string[]): unknown {
  const node = getNodeAtPath(parseJsonc(text), path);
  return node ? nodeToValue(node) : undefined;
}

export function deepEqualJsonc(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => deepEqualJsonc(item, b[idx]));
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => Object.prototype.hasOwnProperty.call(objB, key) && deepEqualJsonc(objA[key], objB[key]));
}

function detectIndentUnit(text: string): string {
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const match = /^(\t+|[ ]+)\S/.exec(line);
    if (match?.[1]) {
      return match[1].startsWith("\t") ? "\t" : match[1];
    }
  }
  return "  ";
}

function lineStartOf(text: string, pos: number): number {
  const idx = text.lastIndexOf("\n", Math.max(0, pos - 1));
  return idx === -1 ? 0 : idx + 1;
}

function indentPrefixAt(text: string, pos: number): string {
  const start = lineStartOf(text, pos);
  const prefix = text.slice(start, pos);
  return /^[ \t]*$/.test(prefix) ? prefix : "";
}

function lineIndentOf(text: string, pos: number): string {
  const start = lineStartOf(text, pos);
  const prefix = text.slice(start, pos);
  const match = /^[ \t]*/.exec(prefix);
  return match ? match[0] : "";
}

function detectEol(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function formatJsonValue(value: unknown, baseIndent: string, unit: string, eol: string): string {
  const json = JSON.stringify(value, null, unit);
  if (json === undefined) {
    throw new Error("Cannot serialize undefined JSONC value");
  }
  if (!json.includes("\n")) {
    return json;
  }
  return json.split("\n").join(eol + baseIndent);
}

function wrapRemaining(path: readonly string[], value: unknown): unknown {
  let current: unknown = value;
  for (let i = path.length - 1; i >= 0; i--) {
    const key = path[i]!;
    current = { [key]: current };
  }
  return current;
}

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function applyEdits(text: string, edits: readonly TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  for (const edit of sorted) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

function objectCloseIndent(text: string, obj: JsoncObjectNode, fallbackIndent: string): string {
  const closePos = obj.end - 1;
  const start = lineStartOf(text, closePos);
  const prefix = text.slice(start, closePos);
  return /^[ \t]*$/.test(prefix) ? prefix : fallbackIndent;
}

function insertPropertyIntoObject(
  text: string,
  obj: JsoncObjectNode,
  key: string,
  value: unknown,
  fallbackCloseIndent: string,
  unit: string,
  eol: string,
): string {
  const closeIndent = objectCloseIndent(text, obj, fallbackCloseIndent);
  const keyLiteral = JSON.stringify(key);
  const props = obj.properties;
  const edits: TextEdit[] = [];

  if (props.length === 0) {
    const propIndent = closeIndent + unit;
    const valueText = formatJsonValue(value, propIndent, unit, eol);
    const line = `${propIndent}${keyLiteral}: ${valueText}`;
    const innerStart = obj.start + 1;
    const innerEnd = obj.end - 1;
    const inner = text.slice(innerStart, innerEnd);
    if (inner.trim().length === 0) {
      edits.push({ start: innerStart, end: innerEnd, text: `${eol}${line}${eol}${closeIndent}` });
    } else {
      // Preserve comments inside an otherwise-empty object.
      edits.push({ start: innerStart, end: innerStart, text: `${eol}${line}${eol}${closeIndent}` });
    }
    return applyEdits(text, edits);
  }

  const last = props[props.length - 1]!;
  const lastLinePrefix = indentPrefixAt(text, last.start);
  const propIndent = lastLinePrefix.length > 0 ? lastLinePrefix : closeIndent + unit;
  const valueText = formatJsonValue(value, propIndent, unit, eol);
  const line = `${propIndent}${keyLiteral}: ${valueText}`;

  if (last.comma !== undefined) {
    // Trailing comma exists after the last property; insert after it without adding another comma.
    const insertPos = last.comma + 1;
    edits.push({ start: insertPos, end: insertPos, text: `${eol}${line}` });
  } else {
    const insertPos = last.value.end;
    edits.push({ start: insertPos, end: insertPos, text: `,${eol}${line}` });
  }
  return applyEdits(text, edits);
}

function setInObjectNode(
  text: string,
  obj: JsoncObjectNode,
  path: readonly string[],
  value: unknown,
  nodeCloseIndent: string,
  unit: string,
  eol: string,
): string {
  const [key, ...rest] = path;
  if (key === undefined) {
    return formatJsonValue(value, nodeCloseIndent, unit, eol);
  }
  const prop = findProperty(obj, key);
  if (rest.length === 0) {
    if (!prop) {
      return insertPropertyIntoObject(text, obj, key, value, nodeCloseIndent, unit, eol);
    }
    const propIndent = indentPrefixAt(text, prop.start) || lineIndentOf(text, prop.start);
    const valueText = formatJsonValue(value, propIndent || nodeCloseIndent + unit, unit, eol);
    if (text.slice(prop.value.start, prop.value.end) === valueText) {
      return text;
    }
    return applyEdits(text, [{ start: prop.value.start, end: prop.value.end, text: valueText }]);
  }

  if (!prop) {
    const nested = wrapRemaining(rest, value);
    return insertPropertyIntoObject(text, obj, key, nested, nodeCloseIndent, unit, eol);
  }
  if (prop.value.type !== "object") {
    const nested = wrapRemaining(rest, value);
    const propIndent = indentPrefixAt(text, prop.start) || lineIndentOf(text, prop.start) || nodeCloseIndent + unit;
    const valueText = formatJsonValue(nested, propIndent, unit, eol);
    return applyEdits(text, [{ start: prop.value.start, end: prop.value.end, text: valueText }]);
  }
  const childCloseIndent = objectCloseIndent(text, prop.value, nodeCloseIndent + unit);
  const newChild = setInObjectNode(text, prop.value, rest, value, childCloseIndent, unit, eol);
  if (newChild === text) {
    return text;
  }
  const trimmedChild = newChild.slice(prop.value.start, newChild.length - (text.length - prop.value.end));
  return applyEdits(text, [{ start: prop.value.start, end: prop.value.end, text: trimmedChild }]);
}

/**
 * Set a value at `path` in a JSONC document, preserving comments/formatting of everything else.
 * Throws if the document is invalid JSONC or the root is not an object.
 */
export function setJsoncValue(text: string, path: readonly string[], value: unknown): string {
  if (path.length === 0) {
    throw new Error("setJsoncValue requires a non-empty path");
  }
  const root = parseJsonc(text);
  if (root.type !== "object") {
    throw new JsoncParseError("JSONC root must be an object", root.start);
  }
  const unit = detectIndentUnit(text);
  const eol = detectEol(text);
  const newRoot = setInObjectNode(text, root, path, value, "", unit, eol);
  if (newRoot === text) {
    return text;
  }
  const result = newRoot.slice(root.start, newRoot.length - (text.length - root.end));
  const updated = text.slice(0, root.start) + result + text.slice(root.end);
  // Sanity check: patched document must still parse.
  parseJsonc(updated);
  return updated;
}

function removePropertyFromObject(text: string, obj: JsoncObjectNode, key: string): string {
  const idx = obj.properties.findIndex((prop) => prop.key === key);
  if (idx === -1) {
    return text;
  }
  const prop = obj.properties[idx]!;
  const edits: TextEdit[] = [];
  const lineStart = lineStartOf(text, prop.start);
  const prefix = text.slice(lineStart, prop.start);
  const startsLine = /^[ \t]*$/.test(prefix);
  const deleteStart = startsLine ? lineStart : prop.start;

  const consumeLineTail = (from: number, endInclusive: number): number => {
    let cursor = endInclusive;
    while (cursor < text.length && (text[cursor] === " " || text[cursor] === "\t")) {
      cursor++;
    }
    if (text[cursor] === "\r" && text[cursor + 1] === "\n") return cursor + 2;
    if (text[cursor] === "\n") return cursor + 1;
    return endInclusive;
  };

  if (prop.comma !== undefined) {
    const end = consumeLineTail(prop.comma + 1, prop.comma + 1);
    edits.push({ start: deleteStart, end, text: "" });
    return applyEdits(text, edits);
  }

  if (obj.properties.length === 1) {
    const end = consumeLineTail(prop.end, prop.end);
    edits.push({ start: deleteStart, end, text: "" });
    return applyEdits(text, edits);
  }

  const prev = obj.properties[idx - 1]!;
  if (prev.comma === undefined) {
    // Malformed JSONC would have failed parsing; defensive fallback.
    edits.push({ start: deleteStart, end: prop.end, text: "" });
    return applyEdits(text, edits);
  }
  const between = text.slice(prev.comma + 1, prop.start);
  if (!between.includes("\n")) {
    // Same line as previous property: remove the comma and the property together.
    edits.push({ start: prev.comma, end: prop.end, text: "" });
    return applyEdits(text, edits);
  }
  const lineEnd = consumeLineTail(prop.end, prop.end);
  edits.push({ start: prev.comma, end: prev.comma + 1, text: "" });
  edits.push({ start: deleteStart, end: lineEnd, text: "" });
  return applyEdits(text, edits);
}

/** Remove a property at `path` (e.g. ["mcp", "servers", "gobp"]), preserving everything else. */
export function deleteJsoncProperty(text: string, path: readonly string[]): string {
  if (path.length === 0) {
    throw new Error("deleteJsoncProperty requires a non-empty path");
  }
  const root = parseJsonc(text);
  if (root.type !== "object") {
    return text;
  }
  const parentPath = path.slice(0, -1);
  const key = path[path.length - 1]!;
  const parentNode = getNodeAtPath(root, parentPath);
  if (!parentNode || parentNode.type !== "object") {
    return text;
  }
  const newParentText = removePropertyFromObject(text, parentNode, key);
  if (newParentText === text) {
    return text;
  }
  const result = newParentText.slice(parentNode.start, newParentText.length - (text.length - parentNode.end));
  const updated = text.slice(0, parentNode.start) + result + text.slice(parentNode.end);
  parseJsonc(updated);
  return updated;
}
