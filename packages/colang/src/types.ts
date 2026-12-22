import { QUAL_CATALOG } from "../../core-model/src/options.ts";

export const COLANG_VERSION = "0.1";
export const MAX_COLANG_BYTES = 262_144;
export const MAX_COLANG_STATES = 256;
export const MAX_COLANG_TRANSITIONS = 2048;
export const MAX_INDENT_DEPTH = 4;
export const MAX_NAME_LENGTH = 200;
export const MAX_OUTPUT_LENGTH = 256;
export const MAX_EVENT_LENGTH = 128;
export const MAX_STRING_LENGTH = 4096;
export const MAX_ERRORS = 50;
export const MAX_EPOCH_STEPS = 1024;

export const STATE_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
export const EVENT_TOKEN_PATTERN = /^[A-Za-z0-9_.:+-]+$/;
export const FORBIDDEN_VALUE_SCHEME_RE = /^(?:data|file|https?|ftp|wss?|javascript|vbscript):/i;
export const EVENT_HANDLER_KEY_RE = /^on(?:[a-z_-]|$)/i;

export const ACTION_VALUES = Object.freeze(["none", "log", "trace", "breakpoint"] as const);
export const STATE_KINDS = Object.freeze(["initial", "normal", "accept", "gate", "error"] as const);
export const META_KEYS = Object.freeze([
  "owner", "c4_layer", "harness_family", "qual_target", "provenance", "description",
] as const);
export const HARNESS_FAMILIES = Object.freeze(["google", "anthropic", "codex", "opencode", "moore"] as const);
export const QUAL_TARGET_IDS = Object.freeze(QUAL_CATALOG.map((qual) => qual.id));

export const FORBIDDEN_EXECUTABLE_KEYS = Object.freeze([
  "exec", "execute", "executable", "executables", "command", "commands", "cmd", "cmds", "shell", "shells",
  "bash", "powershell", "script", "scripts", "eval", "evaluate", "function", "functions", "code", "hook",
  "hooks", "run", "runs", "spawn", "spawns", "process", "require", "import", "plugin", "plugins", "payload",
  "payloads", "binary", "binaries", "native", "module", "modules", "webhook", "webhooks", "preload",
  "postload", "preinstall", "postinstall", "handler", "handlers", "callback", "callbacks", "fetch", "url",
  "urls", "uri", "uris", "href", "hrefs", "__proto__", "constructor", "prototype",
]);
const FORBIDDEN_KEY_SET = new Set<string>(FORBIDDEN_EXECUTABLE_KEYS);

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEY_SET.has(key.toLowerCase()) || EVENT_HANDLER_KEY_RE.test(key);
}

export type ColangErrorCode =
  | "E_SYNTAX" | "E_SIZE_CAP" | "E_TURING_LOOP" | "E_COLANG_V1_AMBIGUOUS" | "E_FORBIDDEN_EXEC"
  | "E_INVALID_META" | "E_MOORE_OUTPUT_MISSING" | "E_OUTPUT_UNDECLARED" | "E_NONDETERMINISTIC_EDGE" | "E_SM_VALIDATION";

export interface ColangError { code: ColangErrorCode; message: string; line?: number; col?: number }

export class ColangCompileError extends Error {
  constructor(
    public readonly code: ColangErrorCode,
    message: string,
    public readonly line?: number,
    public readonly col?: number,
  ) {
    super(message);
    this.name = "ColangCompileError";
  }
  toError(): ColangError {
    return { code: this.code, message: this.message, ...(this.line !== undefined ? { line: this.line } : {}), ...(this.col !== undefined ? { col: this.col } : {}) };
  }
}

export type ColangDiagnostics = { unreachableStates: string[]; sinkStates: string[]; selfLoops: string[]; productiveCycles: string[]; livelockCycles: string[]; deadlockFree: boolean; allReachable: boolean };
export type ColangEpochStep = { epoch: number; from: string; input: string; to: string; output: string; action?: "log" | "trace" | "breakpoint"; kind: "initial" | "normal" | "accept" | "gate" | "error"; selfRecursive: boolean; accepted: boolean };
export type ColangEpochTrace = { machine: string; initialState: string; initialOutput: string; inputs: string[]; outputs: string[]; epochs: ColangEpochStep[]; finalState: string; finalOutput: string; accepted: boolean };

export interface SmDocumentOut {
  sm: "0.1";
  name: string;
  machineKind: "moore";
  initialState: string;
  events: string[];
  states: Array<{ id: string; kind: "initial" | "normal" | "accept"; output: string }>;
  transitions: Array<{ from: string; to: string; event: string; action?: "log" | "trace" | "breakpoint" }>;
  extensions: { moore: Record<string, unknown> };
}
