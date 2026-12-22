// allow: SIZE_OK — single-file dependency-free .sm v0 validator, security scanner, canonicalizer, and importer/exporter.
import { createHash } from "node:crypto";
import type { CompiledAutomaton, StateKind } from "./nl-automaton-compiler.ts";
import type {
  NormalizedStructuredDefinition,
  NormalizedStructuredState,
  NormalizedStructuredTransition,
  SmDocumentMetadata,
} from "../../../core-model/src/options.ts";

export const SM_VERSION = "0.1";
export const SM_MEDIA_TYPE = "application/sm+json";

export const MAX_SM_BYTES = 1024 * 1024;
export const MAX_STATES = 1000;
export const MAX_TRANSITIONS = 5000;
export const MAX_IMAGES = 256;
export const MAX_NESTING_DEPTH = 16;
export const MAX_NODES = 20000;
export const MAX_STRING_LENGTH = 4096;
export const MAX_NAME_LENGTH = 200;
export const MAX_OUTPUT_LENGTH = 256;
export const MAX_LABEL_LENGTH = 256;
export const MAX_EVENT_LENGTH = 128;
export const MAX_ERRORS = 50;

export const MACHINE_KINDS = Object.freeze(["moore"] as const);
export const STATE_KINDS = Object.freeze(["initial", "normal", "accept"] as const);
export const ACTION_VALUES = Object.freeze(["none", "log", "trace", "breakpoint"] as const);
export const ALLOWED_EXTENSION_NAMESPACES = Object.freeze(["*"] as const);
export const RESERVED_EXTENSION_NAMESPACES = Object.freeze(["sm"] as const);
export const SM_IMPORT_PAYLOAD_KEYS = Object.freeze(["sm", "text", "document"] as const);
export const SM_IMPORT_OPTION_KEYS = Object.freeze(["dryRun"] as const);
export const SM_EXPORT_OPTION_KEYS = Object.freeze(["raw"] as const);

export const FORBIDDEN_EXECUTABLE_KEYS = Object.freeze([
  "exec", "execute", "executable", "executables",
  "command", "commands", "cmd", "cmds",
  "shell", "shells", "bash", "powershell",
  "script", "scripts", "eval", "evaluate",
  "function", "functions", "code", "hook", "hooks",
  "run", "runs", "spawn", "spawns", "process", "require", "import",
  "plugin", "plugins", "payload", "payloads", "binary", "binaries",
  "native", "module", "modules", "webhook", "webhooks",
  "preload", "postload", "preinstall", "postinstall",
  "handler", "handlers", "callback", "callbacks", "fetch",
  "url", "urls", "uri", "uris", "href", "hrefs",
  "__proto__", "constructor", "prototype",
]);

export const STATE_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
export const EVENT_TOKEN_PATTERN = /^[A-Za-z0-9_.:+-]+$/;
export const EXTENSION_NAMESPACE_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;
export const SM_VERSION_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export const IMAGE_REF_KEYS = Object.freeze([
  "image", "images", "imageref", "imagerefs", "stateimage", "stateimages",
]);

export const SM_VALIDATION_OPTIONS = Object.freeze({
  version: SM_VERSION,
  machineKinds: MACHINE_KINDS,
  stateKinds: STATE_KINDS,
  actions: ACTION_VALUES,
  allowedExtensionNamespaces: ALLOWED_EXTENSION_NAMESPACES,
  importPayloadKeys: SM_IMPORT_PAYLOAD_KEYS,
  importOptionKeys: SM_IMPORT_OPTION_KEYS,
  exportOptionKeys: SM_EXPORT_OPTION_KEYS,
});

export type SmStateKind = (typeof STATE_KINDS)[number];
export type SmAction = (typeof ACTION_VALUES)[number];

export interface SmState {
  id: string;
  kind: SmStateKind;
  output: string;
  label?: string;
  description?: string;
}

export interface SmTransition {
  from: string;
  to: string;
  event: string;
  action?: SmAction;
  label?: string;
  description?: string;
}

export interface SmDocument {
  sm: typeof SM_VERSION;
  name: string;
  description?: string;
  machineKind: "moore";
  initialState: string;
  events?: string[];
  states: SmState[];
  transitions: SmTransition[];
  images?: string[];
  extensions?: Record<string, Record<string, unknown>>;
}

export interface SmValidationError {
  code: string;
  path: string;
  message: string;
}

export interface SmValidationResult {
  valid: boolean;
  errors: SmValidationError[];
}

export interface SmImportSuccess {
  ok: true;
  document: SmDocument;
  definition: NormalizedStructuredDefinition;
  canonicalSm: string;
  identity: string;
}

export interface SmImportFailure {
  ok: false;
  errors: SmValidationError[];
}

export type SmImportResult = SmImportSuccess | SmImportFailure;

export interface SmImportRequest {
  kind: "text" | "document";
  text?: string;
  document?: unknown;
  dryRun: boolean;
}

export type SmImportRequestResult =
  | { ok: true; request: SmImportRequest }
  | { ok: false; errors: SmValidationError[] };

const FORBIDDEN_KEY_SET = new Set(FORBIDDEN_EXECUTABLE_KEYS);
const EVENT_HANDLER_KEY_RE = /^on(?:[a-z_-]|$)/i;
const FORBIDDEN_VALUE_SCHEME_RE = /^(?:data|file|https?|ftp|wss?|javascript|vbscript):/i;
const SHA256_IMAGE_RE = /^sha256:[0-9a-f]{64}$/;
const NAMED_IMAGE_RE = /^img-[A-Za-z0-9]{1,64}$/;
const IMAGE_REF_KEY_SET = new Set(IMAGE_REF_KEYS);

const TOP_LEVEL_REQUIRED = Object.freeze(["sm", "name", "machineKind", "initialState", "states", "transitions"]);
const TOP_LEVEL_ALLOWED = new Set([...TOP_LEVEL_REQUIRED, "description", "events", "extensions", "images"]);
const STATE_REQUIRED = Object.freeze(["id", "kind", "output"]);
const STATE_ALLOWED = new Set([...STATE_REQUIRED, "label", "description"]);
const TRANSITION_REQUIRED = Object.freeze(["from", "to", "event"]);
const TRANSITION_ALLOWED = new Set([...TRANSITION_REQUIRED, "action", "label", "description"]);
const ENVELOPE_ALLOWED = new Set<string>([...SM_IMPORT_PAYLOAD_KEYS, ...SM_IMPORT_OPTION_KEYS]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function describeType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pushError(errors: SmValidationError[], code: string, path: string, message: string): void {
  if (errors.length >= MAX_ERRORS) return;
  errors.push({ code, path, message });
}

export function isForbiddenKey(key: string): boolean {
  if (typeof key !== "string") return true;
  if (FORBIDDEN_KEY_SET.has(key.toLowerCase())) return true;
  return EVENT_HANDLER_KEY_RE.test(key);
}

export function validateImageRef(ref: unknown): string | null {
  if (typeof ref !== "string") return `expected a string, got ${describeType(ref)}`;
  if (/^data:/i.test(ref)) return "data: URLs are forbidden";
  if (/^(?:file|https?|ftp|wss?|javascript|vbscript):/i.test(ref)) {
    return "network and file URL schemes are forbidden";
  }
  if (ref.includes("..") || ref.includes("/") || ref.includes("\\") || ref.includes("\0")) {
    return "path traversal and path separators are forbidden";
  }
  if (SHA256_IMAGE_RE.test(ref) || NAMED_IMAGE_RE.test(ref)) return null;
  return "must be sha256:<64 lowercase hex characters> or img-<alphanumeric>";
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function checkByteSize(text: string): SmValidationError[] {
  if (text.length > MAX_SM_BYTES) {
    return [{ code: "SIZE_LIMIT_EXCEEDED", path: "$", message: `Input exceeds maximum of ${MAX_SM_BYTES} bytes.` }];
  }
  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > MAX_SM_BYTES) {
    return [
      {
        code: "SIZE_LIMIT_EXCEEDED",
        path: "$",
        message: `Input ${byteLength} bytes exceeds maximum of ${MAX_SM_BYTES} bytes.`,
      },
    ];
  }
  return [];
}

interface DuplicateFrame {
  type: "object" | "array";
  keys: Set<string>;
  expectKey: boolean;
  key: string | null;
  index: number;
}

function duplicatePath(stack: DuplicateFrame[]): string {
  let path = "$";
  for (const frame of stack) {
    if (frame.type === "object" && frame.key !== null) path += `.${frame.key}`;
    else if (frame.type === "array") path += `[${frame.index}]`;
  }
  return path;
}

function findDuplicateMembers(source: string): SmValidationError[] {
  const errors: SmValidationError[] = [];
  const stack: DuplicateFrame[] = [];
  const length = source.length;
  let i = 0;
  while (i < length) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "{") {
      stack.push({ type: "object", keys: new Set(), expectKey: true, key: null, index: 0 });
      i += 1;
      continue;
    }
    if (ch === "[") {
      stack.push({ type: "array", keys: new Set(), expectKey: false, key: null, index: 0 });
      i += 1;
      continue;
    }
    if (ch === "}" || ch === "]") {
      stack.pop();
      i += 1;
      continue;
    }
    if (ch === ":") {
      i += 1;
      continue;
    }
    if (ch === ",") {
      const top = stack[stack.length - 1];
      if (top?.type === "object") top.expectKey = true;
      else if (top?.type === "array") top.index += 1;
      i += 1;
      continue;
    }
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < length) {
        const c = source[i]!;
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      const top = stack[stack.length - 1];
      if (top?.type === "object" && top.expectKey) {
        let key = source.slice(start, i);
        try {
          key = JSON.parse(key) as string;
        } catch {
          // JSON.parse of the whole document already validated the literal.
        }
        const parent = stack.slice(0, -1);
        const path = `${duplicatePath(parent)}.${key}`;
        if (top.keys.has(key)) {
          pushError(errors, "DUPLICATE_FIELD", path, `Duplicate member name "${key}".`);
        } else {
          top.keys.add(key);
        }
        top.key = key;
        top.expectKey = false;
      }
      continue;
    }
    while (i < length && !/[\s{}\[\]:,"]/.test(source[i]!)) i += 1;
  }
  return errors;
}

function parseSmDocumentText(text: string): { ok: true; doc: unknown } | { ok: false; errors: SmValidationError[] } {
  if (typeof text !== "string") {
    return {
      ok: false,
      errors: [{ code: "INVALID_TYPE", path: "$", message: `Input must be a string, got ${describeType(text)}.` }],
    };
  }
  const sizeErrors = checkByteSize(text);
  if (sizeErrors.length > 0) return { ok: false, errors: sizeErrors };
  const source = stripBom(text);
  let doc: unknown;
  try {
    doc = JSON.parse(source);
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          code: "INVALID_JSON",
          path: "$",
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
  const duplicateErrors = findDuplicateMembers(source);
  if (duplicateErrors.length > 0) return { ok: false, errors: duplicateErrors };
  return { ok: true, doc };
}

interface SafetyContext {
  nodes: number;
  seen: Set<object>;
}

function checkImageRefValue(child: unknown, path: string, errors: SmValidationError[]): void {
  if (typeof child === "string") {
    const reason = validateImageRef(child);
    if (reason) pushError(errors, "INVALID_IMAGE_REF", path, `Invalid image reference (${reason}).`);
    return;
  }
  if (Array.isArray(child)) {
    child.forEach((ref, index) => {
      const reason = validateImageRef(ref);
      if (reason) pushError(errors, "INVALID_IMAGE_REF", `${path}[${index}]`, `Invalid image reference (${reason}).`);
    });
    return;
  }
  pushError(errors, "INVALID_IMAGE_REF", path, "Image references must be a string or an array of strings.");
}

function scanSafety(
  value: unknown,
  path: string,
  depth: number,
  ctx: SafetyContext,
  errors: SmValidationError[],
): void {
  ctx.nodes += 1;
  if (ctx.nodes > MAX_NODES) {
    pushError(errors, "NODE_LIMIT_EXCEEDED", path, `Document exceeds maximum node count ${MAX_NODES}.`);
    return;
  }
  if (errors.length >= MAX_ERRORS) return;
  if (depth > MAX_NESTING_DEPTH) {
    pushError(errors, "DEPTH_LIMIT_EXCEEDED", path, `Nesting exceeds maximum depth ${MAX_NESTING_DEPTH}.`);
    return;
  }
  if (typeof value === "string") {
    if (value.length > MAX_STRING_LENGTH) {
      pushError(errors, "STRING_TOO_LONG", path, `String exceeds maximum length ${MAX_STRING_LENGTH}.`);
    }
    const trimmed = value.trim();
    if (FORBIDDEN_VALUE_SCHEME_RE.test(trimmed) || trimmed.startsWith("\\\\")) {
      pushError(errors, "FORBIDDEN_URL_VALUE", path, "Forbidden URL or UNC path value.");
    }
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (ctx.seen.has(value)) {
    pushError(errors, "CYCLIC_VALUE", path, "Cyclic value is not allowed.");
    return;
  }
  ctx.seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanSafety(item, `${path}[${index}]`, depth + 1, ctx, errors));
  } else {
    for (const key of Object.keys(value)) {
      const child = (value as Record<string, unknown>)[key];
      const childPath = `${path}.${key}`;
      if (isForbiddenKey(key)) {
        pushError(errors, "FORBIDDEN_EXECUTABLE_KEY", childPath, `Forbidden executable key "${key}".`);
        continue;
      }
      if (FORBIDDEN_VALUE_SCHEME_RE.test(key.trim()) || key.trim().startsWith("\\\\")) {
        pushError(errors, "FORBIDDEN_URL_KEY", childPath, "Forbidden URL or UNC path key.");
        continue;
      }
      if (!(path === "$" && key === "images") && IMAGE_REF_KEY_SET.has(key.toLowerCase())) {
        checkImageRefValue(child, childPath, errors);
        continue;
      }
      scanSafety(child, childPath, depth + 1, ctx, errors);
    }
  }
  ctx.seen.delete(value);
}

function checkAllowedMembers(
  value: Record<string, unknown>,
  allowed: Set<string>,
  basePath: string,
  errors: SmValidationError[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key) && !isForbiddenKey(key)) {
      pushError(errors, "UNKNOWN_FIELD", `${basePath}.${key}`, `Unknown field "${key}".`);
    }
  }
}

function checkString(
  value: unknown,
  path: string,
  errors: SmValidationError[],
  options: { nonEmpty?: boolean; maxLength?: number } = {},
): value is string {
  if (typeof value !== "string") {
    pushError(errors, "INVALID_TYPE", path, "Expected a string.");
    return false;
  }
  if (options.nonEmpty && value.length === 0) {
    pushError(errors, "INVALID_VALUE", path, "Expected a non-empty string.");
    return false;
  }
  if (options.maxLength !== undefined && value.length > options.maxLength) {
    pushError(errors, "INVALID_VALUE", path, `Expected a string of at most ${options.maxLength} characters.`);
    return false;
  }
  return true;
}

function validateEvents(doc: Record<string, unknown>, errors: SmValidationError[]): Set<string> | null {
  if (!Object.hasOwn(doc, "events")) return null;
  if (!Array.isArray(doc.events)) {
    pushError(errors, "INVALID_TYPE", "$.events", "Expected an array of event tokens.");
    return null;
  }
  if (doc.events.length === 0) {
    pushError(errors, "INVALID_VALUE", "$.events", "Declared events must not be empty.");
  }
  const declared = new Set<string>();
  doc.events.forEach((event, index) => {
    const path = `$.events[${index}]`;
    if (typeof event !== "string") {
      pushError(errors, "INVALID_TYPE", path, "Event token must be a string.");
      return;
    }
    if (!EVENT_TOKEN_PATTERN.test(event) || event.length > MAX_EVENT_LENGTH) {
      pushError(errors, "INVALID_EVENT_NAME", path, `Event token "${event}" fails the event grammar.`);
      return;
    }
    if (declared.has(event)) {
      pushError(errors, "DUPLICATE_EVENT", path, `Duplicate event token "${event}".`);
      return;
    }
    declared.add(event);
  });
  return declared;
}

function validateStates(
  doc: Record<string, unknown>,
  errors: SmValidationError[],
): { stateIds: Set<string> | null; statesById: Map<string, Record<string, unknown>> } {
  const stateIds = new Set<string>();
  const statesById = new Map<string, Record<string, unknown>>();
  let initialStates = 0;

  if (!Array.isArray(doc.states)) {
    pushError(errors, "INVALID_TYPE", "$.states", "Expected an array of states.");
    return { stateIds: null, statesById };
  }
  if (doc.states.length === 0) {
    pushError(errors, "INVALID_VALUE", "$.states", "At least one state is required.");
  }
  if (doc.states.length > MAX_STATES) {
    pushError(errors, "SIZE_LIMIT_EXCEEDED", "$.states", `States must contain at most ${MAX_STATES} entries.`);
  }

  doc.states.forEach((state, index) => {
    const path = `$.states[${index}]`;
    if (!isPlainObject(state)) {
      pushError(errors, "INVALID_TYPE", path, "Expected a state object.");
      return;
    }
    checkAllowedMembers(state, STATE_ALLOWED, path, errors);
    for (const field of STATE_REQUIRED) {
      if (!Object.hasOwn(state, field)) {
        pushError(errors, "MISSING_FIELD", `${path}.${field}`, `Missing required field "${field}".`);
      }
    }

    if (Object.hasOwn(state, "id")) {
      if (typeof state.id !== "string") {
        pushError(errors, "INVALID_TYPE", `${path}.id`, "State id must be a string.");
      } else if (!STATE_ID_PATTERN.test(state.id)) {
        pushError(errors, "INVALID_STATE_ID", `${path}.id`, `State id "${state.id}" fails the identifier pattern.`);
      } else if (stateIds.has(state.id)) {
        pushError(errors, "DUPLICATE_STATE_ID", `${path}.id`, `Duplicate state id "${state.id}".`);
      } else {
        stateIds.add(state.id);
        statesById.set(state.id, state);
      }
    }

    if (Object.hasOwn(state, "kind")) {
      if (typeof state.kind !== "string") {
        pushError(errors, "INVALID_TYPE", `${path}.kind`, "State kind must be a string.");
      } else if (!(STATE_KINDS as readonly string[]).includes(state.kind)) {
        pushError(errors, "INVALID_STATE_KIND", `${path}.kind`, `Unknown state kind "${state.kind}".`);
      } else if (state.kind === "initial") {
        initialStates += 1;
      }
    }

    if (Object.hasOwn(state, "output")) {
      checkString(state.output, `${path}.output`, errors, { nonEmpty: true, maxLength: MAX_OUTPUT_LENGTH });
    }
    if (Object.hasOwn(state, "label")) {
      checkString(state.label, `${path}.label`, errors, { nonEmpty: true, maxLength: MAX_LABEL_LENGTH });
    }
    if (Object.hasOwn(state, "description")) {
      checkString(state.description, `${path}.description`, errors);
    }
  });

  if (initialStates === 0) {
    pushError(errors, "MISSING_INITIAL_STATE", "$.states", 'Exactly one state must have kind "initial".');
  } else if (initialStates > 1) {
    pushError(errors, "DUPLICATE_INITIAL_STATE", "$.states", 'Only one state may have kind "initial".');
  }

  return { stateIds, statesById };
}

function validateTransitions(
  doc: Record<string, unknown>,
  stateIds: Set<string> | null,
  declaredEvents: Set<string> | null,
  errors: SmValidationError[],
): void {
  if (!Array.isArray(doc.transitions)) {
    pushError(errors, "INVALID_TYPE", "$.transitions", "Expected an array of transitions.");
    return;
  }
  if (doc.transitions.length > MAX_TRANSITIONS) {
    pushError(
      errors,
      "SIZE_LIMIT_EXCEEDED",
      "$.transitions",
      `Transitions must contain at most ${MAX_TRANSITIONS} entries.`,
    );
  }
  const seen = new Set<string>();
  doc.transitions.forEach((transition, index) => {
    const path = `$.transitions[${index}]`;
    if (!isPlainObject(transition)) {
      pushError(errors, "INVALID_TYPE", path, "Expected a transition object.");
      return;
    }
    checkAllowedMembers(transition, TRANSITION_ALLOWED, path, errors);
    for (const field of TRANSITION_REQUIRED) {
      if (!Object.hasOwn(transition, field)) {
        pushError(errors, "MISSING_FIELD", `${path}.${field}`, `Missing required field "${field}".`);
      }
    }

    for (const endpoint of ["from", "to"] as const) {
      if (!Object.hasOwn(transition, endpoint)) continue;
      const value = transition[endpoint];
      if (typeof value !== "string") {
        pushError(errors, "INVALID_TYPE", `${path}.${endpoint}`, `Transition ${endpoint} must be a string.`);
      } else if (!STATE_ID_PATTERN.test(value)) {
        pushError(errors, "INVALID_STATE_ID", `${path}.${endpoint}`, `State id "${value}" fails the identifier pattern.`);
      } else if (stateIds && !stateIds.has(value)) {
        pushError(
          errors,
          "UNKNOWN_STATE_REF",
          `${path}.${endpoint}`,
          `Transition ${endpoint} references unknown state "${value}".`,
        );
      }
    }

    let eventToken: string | null = null;
    if (Object.hasOwn(transition, "event")) {
      if (typeof transition.event !== "string") {
        pushError(errors, "INVALID_TYPE", `${path}.event`, "Transition event must be a string.");
      } else if (!EVENT_TOKEN_PATTERN.test(transition.event) || transition.event.length > MAX_EVENT_LENGTH) {
        pushError(
          errors,
          "INVALID_EVENT_NAME",
          `${path}.event`,
          `Event token "${transition.event}" fails the event grammar.`,
        );
      } else {
        eventToken = transition.event;
        if (declaredEvents && !declaredEvents.has(transition.event)) {
          pushError(
            errors,
            "UNDECLARED_EVENT",
            `${path}.event`,
            `Event "${transition.event}" is not declared in top-level events.`,
          );
        }
      }
    }

    if (Object.hasOwn(transition, "action")) {
      if (typeof transition.action !== "string") {
        pushError(errors, "INVALID_TYPE", `${path}.action`, "Transition action must be a string.");
      } else if (!(ACTION_VALUES as readonly string[]).includes(transition.action)) {
        pushError(errors, "UNKNOWN_ACTION", `${path}.action`, `Unknown action "${transition.action}".`);
      }
    }
    if (Object.hasOwn(transition, "label")) {
      checkString(transition.label, `${path}.label`, errors, { nonEmpty: true, maxLength: MAX_LABEL_LENGTH });
    }
    if (Object.hasOwn(transition, "description")) {
      checkString(transition.description, `${path}.description`, errors);
    }

    if (typeof transition.from === "string" && eventToken !== null) {
      const key = `${transition.from}\u0000${eventToken}`;
      if (seen.has(key)) {
        pushError(
          errors,
          "DUPLICATE_TRANSITION",
          path,
          `Duplicate transition for from="${transition.from}" event="${eventToken}"; transitions must be deterministic.`,
        );
      } else {
        seen.add(key);
      }
    }
  });
}

function validateExtensions(doc: Record<string, unknown>, errors: SmValidationError[]): void {
  if (!Object.hasOwn(doc, "extensions")) return;
  if (!isPlainObject(doc.extensions)) {
    pushError(errors, "INVALID_TYPE", "$.extensions", "Expected an object mapping namespaces to objects.");
    return;
  }
  for (const namespace of Object.keys(doc.extensions)) {
    const path = `$.extensions.${namespace}`;
    const grammarOk = EXTENSION_NAMESPACE_PATTERN.test(namespace);
    const reserved = namespace === "sm" || namespace.startsWith("sm.");
    if (!grammarOk || reserved) {
      pushError(
        errors,
        "INVALID_EXTENSION_NAMESPACE",
        path,
        reserved
          ? `Extension namespace "${namespace}" is reserved by the .sm specification.`
          : `Invalid extension namespace "${namespace}".`,
      );
    }
    if (!isPlainObject(doc.extensions[namespace])) {
      pushError(errors, "INVALID_EXTENSION_VALUE", path, "Extension namespace value must be a JSON object.");
    }
  }
}

function validateImages(doc: Record<string, unknown>, errors: SmValidationError[]): void {
  if (!Object.hasOwn(doc, "images")) return;
  if (!Array.isArray(doc.images)) {
    pushError(errors, "INVALID_TYPE", "$.images", "Expected an array of image references.");
    return;
  }
  if (doc.images.length > MAX_IMAGES) {
    pushError(errors, "SIZE_LIMIT_EXCEEDED", "$.images", `Images must contain at most ${MAX_IMAGES} references.`);
  }
  doc.images.forEach((ref, index) => {
    const reason = validateImageRef(ref);
    if (reason) pushError(errors, "INVALID_IMAGE_REF", `$.images[${index}]`, `Invalid image reference (${reason}).`);
  });
}

export function validateSmDocument(doc: unknown): SmValidationResult {
  const errors: SmValidationError[] = [];
  if (!isPlainObject(doc)) {
    return {
      valid: false,
      errors: [{ code: "ROOT_NOT_OBJECT", path: "$", message: "Root value must be a JSON object." }],
    };
  }

  const ctx: SafetyContext = { nodes: 0, seen: new Set() };
  scanSafety(doc, "$", 0, ctx, errors);

  checkAllowedMembers(doc, TOP_LEVEL_ALLOWED, "$", errors);
  for (const field of TOP_LEVEL_REQUIRED) {
    if (!Object.hasOwn(doc, field)) {
      pushError(errors, "MISSING_FIELD", `$.${field}`, `Missing required field "${field}".`);
    }
  }

  if (Object.hasOwn(doc, "sm")) {
    if (typeof doc.sm !== "string") {
      pushError(errors, "INVALID_TYPE", "$.sm", 'Version field "sm" must be a string.');
    } else if (doc.sm !== SM_VERSION) {
      pushError(errors, "UNSUPPORTED_VERSION", "$.sm", `Unsupported .sm version "${doc.sm}"; expected "${SM_VERSION}".`);
    }
  }
  if (Object.hasOwn(doc, "name")) {
    checkString(doc.name, "$.name", errors, { nonEmpty: true, maxLength: MAX_NAME_LENGTH });
  }
  if (Object.hasOwn(doc, "description")) {
    checkString(doc.description, "$.description", errors);
  }
  if (Object.hasOwn(doc, "machineKind")) {
    if (typeof doc.machineKind !== "string") {
      pushError(errors, "INVALID_TYPE", "$.machineKind", "machineKind must be a string.");
    } else if (!(MACHINE_KINDS as readonly string[]).includes(doc.machineKind)) {
      pushError(errors, "INVALID_MACHINE_KIND", "$.machineKind", `Unsupported machineKind "${doc.machineKind}".`);
    }
  }

  const declaredEvents = validateEvents(doc, errors);
  const { stateIds, statesById } = validateStates(doc, errors);

  if (Object.hasOwn(doc, "initialState")) {
    if (typeof doc.initialState !== "string") {
      pushError(errors, "INVALID_TYPE", "$.initialState", "initialState must be a string.");
    } else if (stateIds && !stateIds.has(doc.initialState)) {
      pushError(
        errors,
        "UNKNOWN_INITIAL_STATE",
        "$.initialState",
        `initialState references unknown state "${doc.initialState}".`,
      );
    } else if (statesById.has(doc.initialState)) {
      const initial = statesById.get(doc.initialState)!;
      if (initial.kind !== "initial") {
        pushError(
          errors,
          "INITIAL_STATE_KIND_MISMATCH",
          "$.initialState",
          `initialState "${doc.initialState}" must have kind "initial".`,
        );
      }
    }
  }

  if (Object.hasOwn(doc, "transitions")) {
    validateTransitions(doc, stateIds, declaredEvents, errors);
  }
  validateExtensions(doc, errors);
  validateImages(doc, errors);

  return { valid: errors.length === 0, errors };
}

export function validateSmText(text: string): SmValidationResult {
  const parsed = parseSmDocumentText(text);
  if (!parsed.ok) return { valid: false, errors: parsed.errors };
  return validateSmDocument(parsed.doc);
}

export function validateSmBytes(bytes: Uint8Array): SmValidationResult {
  if (!(bytes instanceof Uint8Array)) {
    return {
      valid: false,
      errors: [{ code: "INVALID_TYPE", path: "$", message: `Input must be bytes, got ${describeType(bytes)}.` }],
    };
  }
  if (bytes.byteLength > MAX_SM_BYTES) {
    return {
      valid: false,
      errors: [
        {
          code: "SIZE_LIMIT_EXCEEDED",
          path: "$",
          message: `Input ${bytes.byteLength} bytes exceeds maximum of ${MAX_SM_BYTES} bytes.`,
        },
      ],
    };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return {
      valid: false,
      errors: [{ code: "INVALID_UTF8", path: "$", message: "Input is not valid UTF-8." }],
    };
  }
  return validateSmText(text);
}

export function parseSmImportRequestBody(rawText: string): SmImportRequestResult {
  if (typeof rawText !== "string") {
    return {
      ok: false,
      errors: [{ code: "INVALID_TYPE", path: "$", message: "Request body must be text." }],
    };
  }
  const sizeErrors = checkByteSize(rawText);
  if (sizeErrors.length > 0) return { ok: false, errors: sizeErrors };
  const source = stripBom(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          code: "INVALID_JSON",
          path: "$",
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
  const duplicateErrors = findDuplicateMembers(source);
  if (duplicateErrors.length > 0) return { ok: false, errors: duplicateErrors };
  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      errors: [{ code: "ROOT_NOT_OBJECT", path: "$", message: "Request body must be a JSON object." }],
    };
  }

  const looksLikeEnvelope =
    Object.hasOwn(parsed, "document") ||
    Object.hasOwn(parsed, "text") ||
    (typeof parsed.sm === "string" &&
      (parsed.sm.trimStart().startsWith("{") ||
        (!SM_VERSION_PATTERN.test(parsed.sm) && (Object.hasOwn(parsed, "dryRun") || !Object.hasOwn(parsed, "machineKind")))));

  if (!looksLikeEnvelope) {
    return { ok: true, request: { kind: "document", document: parsed, dryRun: false } };
  }

  const errors: SmValidationError[] = [];
  for (const key of Object.keys(parsed)) {
    if (ENVELOPE_ALLOWED.has(key)) continue;
    if (isForbiddenKey(key)) {
      pushError(errors, "FORBIDDEN_EXECUTABLE_KEY", `$.${key}`, `Forbidden executable key "${key}".`);
    } else {
      pushError(errors, "UNKNOWN_OPTION", `$.${key}`, `Unknown import option "${key}".`);
    }
  }
  let dryRun = false;
  if (Object.hasOwn(parsed, "dryRun")) {
    if (typeof parsed.dryRun !== "boolean") {
      pushError(errors, "INVALID_OPTION", "$.dryRun", "dryRun must be a boolean.");
    } else {
      dryRun = parsed.dryRun;
    }
  }
  const payloadFields = SM_IMPORT_PAYLOAD_KEYS.filter((key) => Object.hasOwn(parsed, key));
  if (payloadFields.length === 0) {
    pushError(errors, "MISSING_FIELD", "$.sm", "Provide .sm text in 'sm' (or 'text') or a parsed 'document'.");
  } else if (payloadFields.length > 1) {
    pushError(errors, "INVALID_OPTION", `$.${payloadFields[1]}`, "Provide only one of sm, text, or document.");
  }
  if (errors.length > 0) return { ok: false, errors };

  const payloadKey = payloadFields[0]!;
  if (payloadKey === "document") {
    return { ok: true, request: { kind: "document", document: parsed.document, dryRun } };
  }
  const payload = parsed[payloadKey];
  if (typeof payload !== "string") {
    return {
      ok: false,
      errors: [{ code: "INVALID_TYPE", path: `$.${payloadKey}`, message: ".sm text must be a string." }],
    };
  }
  return { ok: true, request: { kind: "text", text: payload, dryRun } };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function smDocumentToDefinition(doc: SmDocument): NormalizedStructuredDefinition {
  const states: NormalizedStructuredState[] = doc.states.map((state) => ({
    id: state.id,
    label: state.label ?? "",
    kind: state.kind,
    output: state.output,
    description: state.description ?? "",
    breakpointTools: [],
  }));
  const transitions: NormalizedStructuredTransition[] = doc.transitions.map((transition) => {
    const action = transition.action;
    return {
      from: transition.from,
      to: transition.to,
      event: transition.event,
      ...(action && action !== "none" ? { action } : {}),
      breakpoint: action === "breakpoint",
    };
  });
  const stateHasLabel = doc.states
    .filter((state) => Object.hasOwn(state, "label") && state.label !== undefined)
    .map((state) => state.id);
  const stateDescriptions: Record<string, string> = {};
  for (const state of doc.states) {
    if (Object.hasOwn(state, "description") && state.description !== undefined) {
      stateDescriptions[state.id] = state.description;
    }
  }
  const transitionMeta: Record<string, { label?: string; description?: string; action?: string }> = {};
  for (const transition of doc.transitions) {
    const entry: { label?: string; description?: string; action?: string } = {};
    if (Object.hasOwn(transition, "label") && transition.label !== undefined) entry.label = transition.label;
    if (Object.hasOwn(transition, "description") && transition.description !== undefined) {
      entry.description = transition.description;
    }
    if (transition.action === "none") entry.action = "none";
    if (Object.keys(entry).length > 0) {
      transitionMeta[`${transition.from}\u0000${transition.event}`] = entry;
    }
  }
  const smMetadata: SmDocumentMetadata = {
    ...(doc.description !== undefined ? { description: doc.description } : {}),
    ...(doc.events !== undefined ? { events: [...doc.events] } : {}),
    ...(doc.images !== undefined ? { images: [...doc.images] } : {}),
    ...(doc.extensions !== undefined ? { extensions: cloneJson(doc.extensions) } : {}),
    stateHasLabel,
    ...(Object.keys(stateDescriptions).length > 0 ? { stateDescriptions } : {}),
    ...(Object.keys(transitionMeta).length > 0 ? { transitionMeta } : {}),
  };
  return {
    name: doc.name,
    machineKind: "moore",
    initialState: doc.initialState,
    states,
    transitions,
    smMetadata,
  };
}

export function importSmDocument(doc: unknown): SmImportResult {
  const validation = validateSmDocument(doc);
  if (!validation.valid) return { ok: false, errors: validation.errors };
  const validDoc = doc as SmDocument;
  return {
    ok: true,
    document: validDoc,
    definition: smDocumentToDefinition(validDoc),
    canonicalSm: canonicalSmText(validDoc),
    identity: smIdentity(validDoc),
  };
}

export function importSmText(text: string): SmImportResult {
  const parsed = parseSmDocumentText(text);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  return importSmDocument(parsed.doc);
}

function compilerTitleLabel(id: string): string {
  return id
    .split("_")
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join(" ");
}

function defaultStateDescription(id: string): string {
  return `Automaton state ${compilerTitleLabel(id)}`;
}

function smStateKind(kind: StateKind | string): SmStateKind {
  if (kind === "initial") return "initial";
  if (kind === "accept") return "accept";
  return "normal";
}

function smActionFromEdge(edge: { action?: string; breakpoint?: boolean }): SmAction | undefined {
  if (edge.action && (ACTION_VALUES as readonly string[]).includes(edge.action) && edge.action !== "none") {
    return edge.action as SmAction;
  }
  if (edge.breakpoint) return "breakpoint";
  return undefined;
}

function buildExportDocument(
  source: {
    name: string;
    initialState: string;
    states: Array<{ id: string; kind: string; output: string; label?: string; description?: string }>;
    transitions: Array<{ from: string; to: string; event: string; action?: string; breakpoint?: boolean }>;
    smMetadata?: SmDocumentMetadata;
  },
): SmDocument {
  const meta = source.smMetadata;
  const labelAllowSet = meta?.stateHasLabel ? new Set(meta.stateHasLabel) : null;
  const states: SmState[] = source.states.map((state) => {
    const out: SmState = {
      id: state.id,
      kind: smStateKind(state.kind),
      output: state.output || (state.kind === "accept" ? "1" : "0"),
    };
    const includeLabel = labelAllowSet ? labelAllowSet.has(state.id) : true;
    if (includeLabel && state.label) out.label = state.label;
    if (meta?.stateDescriptions && Object.hasOwn(meta.stateDescriptions, state.id)) {
      out.description = meta.stateDescriptions[state.id];
    } else if (!meta && state.description && state.description !== defaultStateDescription(state.id)) {
      out.description = state.description;
    } else if (meta && !meta.stateDescriptions && state.description && state.description !== defaultStateDescription(state.id)) {
      out.description = state.description;
    }
    return out;
  });
  const transitions: SmTransition[] = source.transitions.map((transition) => {
    const tMeta = meta?.transitionMeta?.[`${transition.from}\u0000${transition.event}`];
    const edgeAction = smActionFromEdge(transition);
    const action =
      edgeAction ??
      (tMeta?.action && (ACTION_VALUES as readonly string[]).includes(tMeta.action)
        ? (tMeta.action as SmAction)
        : undefined);
    const out: SmTransition = {
      from: transition.from,
      to: transition.to,
      event: transition.event,
    };
    if (action) out.action = action;
    if (tMeta?.label !== undefined) out.label = tMeta.label;
    if (tMeta?.description !== undefined) out.description = tMeta.description;
    return out;
  });
  const doc: SmDocument = {
    sm: SM_VERSION,
    name: source.name || "Untitled Moore Machine",
    ...(meta?.description !== undefined ? { description: meta.description } : {}),
    machineKind: "moore",
    initialState: source.initialState,
    ...(meta?.events !== undefined ? { events: [...meta.events] } : {}),
    states,
    transitions,
    ...(meta?.images !== undefined ? { images: [...meta.images] } : {}),
    ...(meta?.extensions !== undefined ? { extensions: cloneJson(meta.extensions) } : {}),
  };
  return doc;
}

export function smDocumentFromDefinition(definition: NormalizedStructuredDefinition): SmDocument {
  return buildExportDocument(definition);
}

export function smDocumentFromAutomaton(automaton: CompiledAutomaton): SmDocument {
  return buildExportDocument(automaton);
}

export function exportSmDocument(
  source: CompiledAutomaton | NormalizedStructuredDefinition,
): SmDocument {
  return "automatonId" in source ? smDocumentFromAutomaton(source) : smDocumentFromDefinition(source);
}

function serializeExtensionValue(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeExtensionValue(item)).join(",")}]`;
  }
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).sort(compareCodeUnits);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${serializeExtensionValue(object[key])}`).join(",")}}`;
}

function serializeState(state: SmState): string {
  const fields = [
    `"id":${JSON.stringify(state.id)}`,
    `"kind":${JSON.stringify(state.kind)}`,
    `"output":${JSON.stringify(state.output)}`,
  ];
  if (state.label !== undefined) fields.push(`"label":${JSON.stringify(state.label)}`);
  if (state.description !== undefined) fields.push(`"description":${JSON.stringify(state.description)}`);
  return `{${fields.join(",")}}`;
}

function serializeTransition(transition: SmTransition): string {
  const fields = [
    `"from":${JSON.stringify(transition.from)}`,
    `"to":${JSON.stringify(transition.to)}`,
    `"event":${JSON.stringify(transition.event)}`,
  ];
  if (transition.action !== undefined) fields.push(`"action":${JSON.stringify(transition.action)}`);
  if (transition.label !== undefined) fields.push(`"label":${JSON.stringify(transition.label)}`);
  if (transition.description !== undefined) fields.push(`"description":${JSON.stringify(transition.description)}`);
  return `{${fields.join(",")}}`;
}

function compareTransitions(a: SmTransition, b: SmTransition): number {
  return (
    compareCodeUnits(a.from, b.from) ||
    compareCodeUnits(a.event, b.event) ||
    compareCodeUnits(a.to, b.to)
  );
}

export function canonicalSmText(doc: SmDocument): string {
  const fields = [`"sm":${JSON.stringify(doc.sm)}`, `"name":${JSON.stringify(doc.name)}`];
  if (doc.description !== undefined) fields.push(`"description":${JSON.stringify(doc.description)}`);
  fields.push(`"machineKind":${JSON.stringify(doc.machineKind)}`, `"initialState":${JSON.stringify(doc.initialState)}`);
  if (doc.events !== undefined) {
    const events = doc.events.slice().sort(compareCodeUnits);
    fields.push(`"events":[${events.map((event) => JSON.stringify(event)).join(",")}]`);
  }
  const states = doc.states.slice().sort((a, b) => compareCodeUnits(a.id, b.id));
  fields.push(`"states":[${states.map((state) => serializeState(state)).join(",")}]`);
  const transitions = doc.transitions.slice().sort(compareTransitions);
  fields.push(`"transitions":[${transitions.map((transition) => serializeTransition(transition)).join(",")}]`);
  if (doc.images !== undefined) {
    fields.push(`"images":[${doc.images.map((ref) => JSON.stringify(ref)).join(",")}]`);
  }
  if (doc.extensions !== undefined) {
    const namespaces = Object.keys(doc.extensions).sort(compareCodeUnits);
    const entries = namespaces.map(
      (namespace) => `${JSON.stringify(namespace)}:${serializeExtensionValue(doc.extensions![namespace])}`,
    );
    fields.push(`"extensions":{${entries.join(",")}}`);
  }
  return `{${fields.join(",")}}`;
}

export function smIdentity(doc: SmDocument): string {
  return createHash("sha256").update(canonicalSmText(doc), "utf8").digest("hex");
}
