import { ColangCompileError, MAX_COLANG_BYTES, MAX_INDENT_DEPTH, MAX_STRING_LENGTH } from "./types.ts";

export type TokenType = "WORD" | "STRING" | "PUNCT" | "ARROW" | "NEWLINE" | "INDENT" | "DEDENT" | "EOF";
export interface Token { type: TokenType; value: string; line: number; col: number }

const WORD_CHAR = /[A-Za-z0-9_.:+-]/;
const WORD_START = /[A-Za-z0-9_.:+-]/;

export function lex(source: string): Token[] {
  if (typeof source !== "string") throw new ColangCompileError("E_SYNTAX", "Source must be a string.");
  if (source.length > MAX_COLANG_BYTES || new TextEncoder().encode(source).byteLength > MAX_COLANG_BYTES) {
    throw new ColangCompileError("E_SIZE_CAP", `Source exceeds maximum of ${MAX_COLANG_BYTES} bytes.`);
  }
  let text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  text = text.replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const tokens: Token[] = [];
  const indents = [0];
  let unit: number | null = null;

  for (let li = 0; li < lines.length; li += 1) {
    const raw = lines[li]!;
    const line = li + 1;
    let i = 0;
    let indent = 0;
    while (i < raw.length) {
      const ch = raw[i]!;
      if (ch === "\t") throw new ColangCompileError("E_SYNTAX", "Tabs are forbidden; use 2 or 4 spaces.", line, i + 1);
      if (ch !== " ") break;
      indent += 1;
      i += 1;
    }
    if (i >= raw.length || raw[i] === "#") continue;
    const top = indents[indents.length - 1]!;
    if (indent > top) {
      if (unit === null) {
        if (indent !== 2 && indent !== 4) throw new ColangCompileError("E_SYNTAX", "Indentation must use 2 or 4 spaces.", line, 1);
        unit = indent;
      }
      if (indent !== top + unit) throw new ColangCompileError("E_SYNTAX", "Unexpected indentation increase.", line, 1);
      indents.push(indent);
      if (indents.length - 1 > MAX_INDENT_DEPTH) throw new ColangCompileError("E_SIZE_CAP", `Indent depth exceeds ${MAX_INDENT_DEPTH}.`, line, 1);
      tokens.push({ type: "INDENT", value: "", line, col: 1 });
    } else if (indent < top) {
      while (indents.length > 1 && indent < indents[indents.length - 1]!) {
        indents.pop();
        tokens.push({ type: "DEDENT", value: "", line, col: 1 });
      }
      if (indent !== indents[indents.length - 1]) throw new ColangCompileError("E_SYNTAX", "Inconsistent dedent.", line, 1);
    }
    let lineHasToken = false;
    while (i < raw.length) {
      const ch = raw[i]!;
      const col = i + 1;
      if (ch === " " || ch === "\t") { i += 1; continue; }
      if (ch === "#") break;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        i += 1;
        let value = "";
        let closed = false;
        while (i < raw.length) {
          const cur = raw[i]!;
          if (cur === "\\") {
            const nxt = raw[i + 1];
            if (nxt === undefined) break;
            value += nxt === "n" ? "\n" : nxt === "t" ? "\t" : nxt === "r" ? "\r" : nxt;
            i += 2;
            continue;
          }
          if (cur === quote) { closed = true; i += 1; break; }
          value += cur;
          i += 1;
        }
        if (!closed) throw new ColangCompileError("E_SYNTAX", "Unterminated string literal.", line, col);
        if (value.includes("\u0000")) throw new ColangCompileError("E_SYNTAX", "NUL bytes are forbidden in string literals.", line, col);
        if (value.length > MAX_STRING_LENGTH) throw new ColangCompileError("E_SIZE_CAP", `String exceeds maximum length ${MAX_STRING_LENGTH}.`, line, col);
        tokens.push({ type: "STRING", value, line, col });
        lineHasToken = true;
        continue;
      }
      if (ch === ":" || ch === "[" || ch === "]" || ch === ",") {
        tokens.push({ type: "PUNCT", value: ch, line, col });
        i += 1;
        lineHasToken = true;
        continue;
      }
      if (ch === "-" && raw[i + 1] === ">") {
        tokens.push({ type: "ARROW", value: "->", line, col });
        i += 2;
        lineHasToken = true;
        continue;
      }
      if (ch === "$") throw new ColangCompileError("E_COLANG_V1_AMBIGUOUS", "Variables ($...) are not part of Moore Colang v0.", line, col);
      if (ch === "@") throw new ColangCompileError("E_COLANG_V1_AMBIGUOUS", "Concurrent or decorator flows (@loop, @...) are forbidden in Moore Colang v0.", line, col);
      if (ch === "=" || ch === "!" || ch === "<" || ch === ">") {
        throw new ColangCompileError("E_COLANG_V1_AMBIGUOUS", "Expressions and guards (=, !=, <, >) are forbidden in Moore Colang v0; use discrete alphabet events.", line, col);
      }
      if (ch === "." && raw[i + 1] === "." && raw[i + 2] === ".") {
        throw new ColangCompileError("E_COLANG_V1_AMBIGUOUS", "The generation operator (...) is not part of Moore Colang v0.", line, col);
      }
      if (WORD_START.test(ch)) {
        let j = i + 1;
        while (j < raw.length && WORD_CHAR.test(raw[j]!)) j += 1;
        let word = raw.slice(i, j);
        if (word.endsWith(":")) {
          word = word.slice(0, -1);
          if (word.length > 0) tokens.push({ type: "WORD", value: word, line, col });
          tokens.push({ type: "PUNCT", value: ":", line, col: col + word.length });
        } else {
          tokens.push({ type: "WORD", value: word, line, col });
        }
        i = j;
        lineHasToken = true;
        continue;
      }
      throw new ColangCompileError("E_SYNTAX", `Unexpected character "${ch}".`, line, col);
    }
    if (lineHasToken) tokens.push({ type: "NEWLINE", value: "", line, col: raw.length + 1 });
  }
  while (indents.length > 1) {
    indents.pop();
    tokens.push({ type: "DEDENT", value: "", line: lines.length, col: 1 });
  }
  tokens.push({ type: "EOF", value: "", line: lines.length, col: 1 });
  return tokens;
}
