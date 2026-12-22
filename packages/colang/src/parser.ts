import { ColangCompileError, MAX_EVENT_LENGTH, MAX_NAME_LENGTH, MAX_OUTPUT_LENGTH, type ColangErrorCode } from "./types.ts";
import { lex, type Token } from "./lexer.ts";

export interface MetaEntry { key: string; value: string; line: number }
export interface ColangEdge { event: string; to: string; action: string; line: number }
export interface ColangState { id: string; output: string; kind: string; pause: string[]; edges: ColangEdge[]; line: number }
export interface ColangAst { name: string; kind: string; meta: MetaEntry[]; alphabet: string[]; outputs: string[]; states: ColangState[] }

const TURING_WORDS = new Set(["while", "for", "repeat", "use", "until", "break", "continue"]);
const COLANG_V1_WORDS = new Set([
  "define", "await", "activate", "deactivate", "parallel", "concurrent", "spawn", "fork",
  "abort", "priority", "when", "else", "elif", "if", "guard", "guards", "cond", "var", "let", "const",
  "global", "send", "emit", "dispatch", "raise", "trigger", "start", "stop", "return", "bot", "user", "or", "and", "goto", "transition",
]);
const KNOWN_KEYS = new Set(["owner", "c4_layer", "harness_family", "qual_target", "provenance", "description"]);
const FORBIDDEN_META_KEYS = new Set(["__proto__", "constructor", "prototype", "exec", "execute", "run", "spawn", "fetch", "eval", "command"]);

function unexpected(word: string, token: Token): never {
  if (TURING_WORDS.has(word)) throw new ColangCompileError("E_TURING_LOOP", `"${word}" is not allowed in Moore Colang v0.`, token.line, token.col);
  if (word === "import") throw new ColangCompileError("E_FORBIDDEN_EXEC", "import is forbidden in Moore Colang v0 (pure, zero-FS compiler).", token.line, token.col);
  if (COLANG_V1_WORDS.has(word)) throw new ColangCompileError("E_COLANG_V1_AMBIGUOUS", `"${word}" is not part of Moore Colang v0.`, token.line, token.col);
  throw new ColangCompileError("E_SYNTAX", `Unexpected token "${word}".`, token.line, token.col);
}

class Parser {
  private index = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token { return this.tokens[this.index]!; }
  private next(): Token { return this.tokens[this.index++]!; }

  private fail(code: ColangErrorCode, message: string, token?: Token): never {
    const t = token ?? this.peek();
    throw new ColangCompileError(code, message, t.line, t.col);
  }

  private expectType(type: Token["type"]): Token {
    const token = this.peek();
    if (token.type !== type) this.fail("E_SYNTAX", `Expected ${type} but found "${token.value || token.type}".`, token);
    return this.next();
  }

  private expectPunct(value: string): Token {
    const token = this.peek();
    if (token.type !== "PUNCT" || token.value !== value) this.fail("E_SYNTAX", `Expected "${value}" but found "${token.value || token.type}".`, token);
    return this.next();
  }

  private expectWord(value?: string): Token {
    const token = this.peek();
    if (token.type !== "WORD" || (value !== undefined && token.value !== value)) {
      if (token.type === "WORD") unexpected(token.value, token);
      this.fail("E_SYNTAX", value ? `Expected "${value}" but found "${token.value || token.type}".` : `Expected identifier but found "${token.value || token.type}".`, token);
    }
    return this.next();
  }

  private expectNewline(): void { this.expectType("NEWLINE"); }

  parseProgram(): ColangAst {
    const head = this.peek();
    if (head.type !== "WORD" || head.value !== "machine") {
      if (head.type === "WORD") unexpected(head.value, head);
      this.fail("E_SYNTAX", 'Expected "machine" declaration.', head);
    }
    this.next();
    const nameToken = this.expectWord();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(nameToken.value)) this.fail("E_SYNTAX", `Invalid machine name "${nameToken.value}".`, nameToken);
    if (nameToken.value.length > MAX_NAME_LENGTH) this.fail("E_SIZE_CAP", `Machine name exceeds ${MAX_NAME_LENGTH} characters.`, nameToken);
    let kind = "moore";
    if (this.peek().type === "WORD" && this.peek().value === "kind") {
      this.next();
      const kindToken = this.expectWord();
      if (kindToken.value !== "moore") this.fail("E_SYNTAX", `Unsupported machine kind "${kindToken.value}"; only "moore" is allowed.`, kindToken);
      kind = kindToken.value;
    }
    this.expectPunct(":");
    this.expectNewline();
    this.expectType("INDENT");
    const ast: ColangAst = { name: nameToken.value, kind, meta: [], alphabet: [], outputs: [], states: [] };
    if (this.peek().type === "WORD" && this.peek().value === "meta") ast.meta = this.parseMetaBlock();
    ast.alphabet = this.parseTokenDecl("alphabet", "event");
    ast.outputs = this.parseTokenDecl("outputs", "output");
    while (this.peek().type === "WORD" && (this.peek().value === "flow" || this.peek().value === "state")) ast.states.push(this.parseStateBlock());
    this.expectType("DEDENT");
    const tail = this.peek();
    if (tail.type !== "EOF") {
      if (tail.type === "WORD" && tail.value === "machine") this.fail("E_COLANG_V1_AMBIGUOUS", "Only one automaton per .co file is allowed in Moore Colang v0.", tail);
      if (tail.type === "WORD") unexpected(tail.value, tail);
      this.fail("E_SYNTAX", `Unexpected token "${tail.value || tail.type}".`, tail);
    }
    return ast;
  }

  private parseMetaBlock(): MetaEntry[] {
    this.expectWord("meta");
    this.expectPunct(":");
    this.expectNewline();
    this.expectType("INDENT");
    const entries: MetaEntry[] = [];
    while (this.peek().type === "WORD") {
      const keyToken = this.next();
      if (!KNOWN_KEYS.has(keyToken.value)) {
        if (/^on(?:[a-z_-]|$)/i.test(keyToken.value) || FORBIDDEN_META_KEYS.has(keyToken.value.toLowerCase())) {
          this.fail("E_FORBIDDEN_EXEC", `Forbidden meta key "${keyToken.value}".`, keyToken);
        }
        this.fail("E_INVALID_META", `Unknown meta key "${keyToken.value}".`, keyToken);
      }
      this.expectPunct(":");
      const valueToken = this.next();
      if (valueToken.type !== "WORD" && valueToken.type !== "STRING") this.fail("E_SYNTAX", `Expected value for meta key "${keyToken.value}".`, valueToken);
      entries.push({ key: keyToken.value, value: valueToken.value, line: keyToken.line });
      this.expectNewline();
    }
    this.expectType("DEDENT");
    return entries;
  }

  private parseTokenDecl(keyword: "alphabet" | "outputs", kind: "event" | "output"): string[] {
    this.expectWord(keyword);
    this.expectPunct("[");
    const values: string[] = [];
    if (this.peek().type !== "PUNCT" || this.peek().value !== "]") {
      for (;;) {
        const token = this.next();
        if (token.type !== "WORD" && token.type !== "STRING") this.fail("E_SYNTAX", `Expected ${kind} token.`, token);
        const value = token.value;
        if (kind === "event") {
          if (!/^[A-Za-z0-9_.:+-]+$/.test(value)) this.fail("E_SYNTAX", `Invalid event token "${value}".`, token);
          if (value.length > MAX_EVENT_LENGTH) this.fail("E_SIZE_CAP", `Event token exceeds ${MAX_EVENT_LENGTH} characters.`, token);
        } else {
          if (value.length === 0) this.fail("E_SYNTAX", "Output token must not be empty.", token);
          if (value.length > MAX_OUTPUT_LENGTH) this.fail("E_SIZE_CAP", `Output token exceeds ${MAX_OUTPUT_LENGTH} characters.`, token);
        }
        if (values.includes(value)) this.fail("E_SYNTAX", `Duplicate ${kind} "${value}".`, token);
        values.push(value);
        if (this.peek().type === "PUNCT" && this.peek().value === ",") { this.next(); continue; }
        break;
      }
    }
    this.expectPunct("]");
    this.expectNewline();
    if (values.length === 0) this.fail("E_SYNTAX", `${keyword} must declare at least one token.`);
    return values;
  }

  private parseStateBlock(): ColangState {
    const head = this.next();
    const idToken = this.expectWord();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(idToken.value)) this.fail("E_SYNTAX", `Invalid state id "${idToken.value}".`, idToken);
    if (idToken.value.length > MAX_NAME_LENGTH) this.fail("E_SIZE_CAP", `State id exceeds ${MAX_NAME_LENGTH} characters.`, idToken);
    this.expectPunct(":");
    this.expectNewline();
    this.expectType("INDENT");
    let output: string | undefined;
    let stateKind = "normal";
    let kindSeen = false;
    let pause: string[] = [];
    let pauseSeen = false;
    const edges: ColangEdge[] = [];
    while (this.peek().type !== "DEDENT" && this.peek().type !== "EOF") {
      const token = this.peek();
      if (token.type !== "WORD") this.fail("E_SYNTAX", `Unexpected token "${token.value || token.type}" in state "${idToken.value}".`, token);
      if (token.value === "output") {
        this.next();
        if (output !== undefined) this.fail("E_SYNTAX", `Duplicate output in state "${idToken.value}".`, token);
        const value = this.next();
        if (value.type !== "WORD" && value.type !== "STRING") this.fail("E_SYNTAX", `Expected output value in state "${idToken.value}".`, value);
        output = value.value;
        this.expectNewline();
        continue;
      }
      if (token.value === "kind") {
        this.next();
        if (kindSeen) this.fail("E_SYNTAX", `Duplicate kind in state "${idToken.value}".`, token);
        kindSeen = true;
        const kindToken = this.expectWord();
        if (!["initial", "normal", "accept", "gate", "error"].includes(kindToken.value)) this.fail("E_SYNTAX", `Unknown state kind "${kindToken.value}".`, kindToken);
        stateKind = kindToken.value;
        this.expectNewline();
        continue;
      }
      if (token.value === "pause") {
        this.next();
        if (pauseSeen) this.fail("E_SYNTAX", `Duplicate pause in state "${idToken.value}".`, token);
        pauseSeen = true;
        this.expectPunct("[");
        const tools: string[] = [];
        if (this.peek().type !== "PUNCT" || this.peek().value !== "]") {
          for (;;) {
            tools.push(this.expectWord().value);
            if (this.peek().type === "PUNCT" && this.peek().value === ",") { this.next(); continue; }
            break;
          }
        }
        this.expectPunct("]");
        this.expectNewline();
        pause = tools;
        continue;
      }
      if (token.value === "match" || token.value === "loop") {
        const isLoop = token.value === "loop";
        this.next();
        const eventToken = this.expectWord();
        if (!/^[A-Za-z0-9_.:+-]+$/.test(eventToken.value) || eventToken.value.length > MAX_EVENT_LENGTH) {
          this.fail("E_SYNTAX", `Invalid event token "${eventToken.value}".`, eventToken);
        }
        let targetId = idToken.value;
        if (!isLoop || this.peek().type === "ARROW") {
          this.expectType("ARROW");
          const targetToken = this.expectWord();
          if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(targetToken.value)) this.fail("E_SYNTAX", `Invalid target state "${targetToken.value}".`, targetToken);
          targetId = targetToken.value;
        }
        let action = "none";
        if (this.peek().type === "WORD" && this.peek().value === "execute") {
          this.next();
          action = this.expectWord().value;
        }
        if (this.peek().type === "WORD") unexpected(this.peek().value, this.peek());
        this.expectNewline();
        edges.push({ event: eventToken.value, to: targetId, action, line: token.line });
        continue;
      }
      unexpected(token.value, token);
    }
    if (output === undefined || output.length === 0) {
      this.fail("E_MOORE_OUTPUT_MISSING", `State "${idToken.value}" must declare a non-empty Moore output lambda(q).`, head);
    }
    this.expectType("DEDENT");
    return { id: idToken.value, output, kind: stateKind, pause, edges, line: head.line };
  }
}

export function parseColang(source: string): ColangAst {
  return new Parser(lex(source)).parseProgram();
}
