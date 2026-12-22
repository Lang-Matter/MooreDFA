import { BREAKPOINT_TOOL_CATALOG } from "../../core-model/src/options.ts";
import {
  ACTION_VALUES, ColangCompileError, FORBIDDEN_VALUE_SCHEME_RE, HARNESS_FAMILIES, MAX_COLANG_STATES,
  MAX_COLANG_TRANSITIONS, MAX_STRING_LENGTH, META_KEYS, QUAL_TARGET_IDS, STATE_KINDS, isForbiddenKey,
  type ColangDiagnostics, type ColangErrorCode,
} from "./types.ts";
import type { ColangAst } from "./parser.ts";

const TOOL_SET = new Set<string>(BREAKPOINT_TOOL_CATALOG);
const ACTION_SET = new Set<string>(ACTION_VALUES);
const KIND_SET = new Set<string>(STATE_KINDS);
const META_KEY_SET = new Set<string>(META_KEYS);
const HARNESS_SET = new Set<string>(HARNESS_FAMILIES);
const QUAL_SET = new Set<string>(QUAL_TARGET_IDS);

function fail(code: ColangErrorCode, message: string, line = 1): never {
  throw new ColangCompileError(code, message, line, 1);
}

function assertSafeValue(value: string, line: number, label: string): void {
  const trimmed = value.trim();
  if (/[\u0000-\u001F\u007F]/.test(value)) fail("E_FORBIDDEN_EXEC", `Control characters are forbidden in ${label}.`, line);
  if (FORBIDDEN_VALUE_SCHEME_RE.test(trimmed) || trimmed.startsWith("\\\\") || trimmed.startsWith("//")) fail("E_FORBIDDEN_EXEC", `Forbidden URL, UNC or device path in ${label}.`, line);
  if (value.length > MAX_STRING_LENGTH) fail("E_SIZE_CAP", `${label} exceeds ${MAX_STRING_LENGTH} characters.`, line);
}

export interface VerifiedColang { meta: Record<string, string | number>; diagnostics: ColangDiagnostics }

export function verifyColang(ast: ColangAst): VerifiedColang {
  const meta: Record<string, string | number> = {};
  for (const entry of ast.meta) {
    if (!META_KEY_SET.has(entry.key) || Object.hasOwn(meta, entry.key)) fail("E_INVALID_META", `Invalid or duplicate meta key "${entry.key}".`, entry.line);
    assertSafeValue(entry.value, entry.line, `meta.${entry.key}`);
    if (entry.key === "c4_layer") {
      if (!/^[1-7]$/.test(entry.value)) fail("E_INVALID_META", "meta.c4_layer must be an integer from 1 to 7.", entry.line);
      meta[entry.key] = Number(entry.value);
    } else if (entry.key === "harness_family") {
      if (!HARNESS_SET.has(entry.value)) fail("E_INVALID_META", `Invalid harness_family "${entry.value}".`, entry.line);
      meta[entry.key] = entry.value;
    } else if (entry.key === "qual_target") {
      if (!QUAL_SET.has(entry.value)) fail("E_INVALID_META", `Invalid qual_target "${entry.value}"; use hyphenated QUAL_CATALOG ids.`, entry.line);
      meta[entry.key] = entry.value;
    } else {
      if (entry.value.trim().length === 0) fail("E_INVALID_META", `meta.${entry.key} must not be empty.`, entry.line);
      meta[entry.key] = entry.value;
    }
  }
  assertSafeValue(ast.name, 1, "machine name");
  if (ast.states.length === 0) fail("E_SYNTAX", "At least one state block is required.");
  if (ast.states.length > MAX_COLANG_STATES) fail("E_SIZE_CAP", `State count exceeds ${MAX_COLANG_STATES}.`);
  const outputSet = new Set(ast.outputs);
  for (const event of ast.alphabet) assertSafeValue(event, 1, "alphabet event");
  for (const output of ast.outputs) assertSafeValue(output, 1, "outputs token");

  const stateIds = new Set<string>();
  let initialCount = 0;
  let transitionCount = 0;
  for (const state of ast.states) {
    if (isForbiddenKey(state.id)) fail("E_FORBIDDEN_EXEC", `Forbidden state identifier "${state.id}".`, state.line);
    if (stateIds.has(state.id)) fail("E_SYNTAX", `Duplicate state id "${state.id}".`, state.line);
    stateIds.add(state.id);
    if (!KIND_SET.has(state.kind)) fail("E_SYNTAX", `Unknown state kind "${state.kind}".`, state.line);
    if (state.kind === "initial") initialCount += 1;
    if (!outputSet.has(state.output)) fail("E_OUTPUT_UNDECLARED", `State "${state.id}" output "${state.output}" is not declared in outputs.`, state.line);
    for (const tool of state.pause) {
      if (!TOOL_SET.has(tool)) fail("E_SYNTAX", `Unknown breakpoint tool "${tool}" in state "${state.id}".`, state.line);
    }
    transitionCount += state.edges.length;
  }
  if (initialCount !== 1) fail("E_SYNTAX", `Exactly one state must have kind initial (found ${initialCount}).`);
  if (transitionCount > MAX_COLANG_TRANSITIONS) fail("E_SIZE_CAP", `Transition count exceeds ${MAX_COLANG_TRANSITIONS}.`);

  const eventSet = new Set(ast.alphabet);
  const seenEdges = new Set<string>();
  for (const state of ast.states) {
    for (const edge of state.edges) {
      if (!ACTION_SET.has(edge.action)) fail("E_FORBIDDEN_EXEC", `Unknown or forbidden action "${edge.action}".`, edge.line);
      if (!stateIds.has(edge.to)) fail("E_SYNTAX", `Transition target "${edge.to}" is not a declared state.`, edge.line);
      if (!eventSet.has(edge.event)) fail("E_SYNTAX", `Event "${edge.event}" is not declared in alphabet.`, edge.line);
      const key = `${state.id}\u0000${edge.event}`;
      if (seenEdges.has(key)) fail("E_NONDETERMINISTIC_EDGE", `Duplicate transition for (${state.id}, ${edge.event}); delta must be deterministic.`, edge.line);
      seenEdges.add(key);
    }
  }
  return { meta, diagnostics: computeDiagnostics(ast) };
}

function computeDiagnostics(ast: ColangAst): ColangDiagnostics {
  const initial = ast.states.find((state) => state.kind === "initial")!;
  const adj = new Map<string, string[]>();
  const rev = new Map<string, string[]>();
  for (const state of ast.states) {
    adj.set(state.id, state.edges.map((edge) => edge.to));
    rev.set(state.id, []);
  }
  for (const state of ast.states) for (const edge of state.edges) rev.get(edge.to)!.push(state.id);
  const reachable = new Set<string>([initial.id]);
  const queue = [initial.id];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const nextState of adj.get(current) ?? []) {
      if (!reachable.has(nextState)) { reachable.add(nextState); queue.push(nextState); }
    }
  }
  const unreachableStates = ast.states.filter((state) => !reachable.has(state.id)).map((state) => state.id).sort();
  const sinkStates = ast.states
    .filter((state) => reachable.has(state.id) && state.kind !== "accept" && (adj.get(state.id)?.length ?? 0) === 0)
    .map((state) => state.id)
    .sort();
  const accepting = ast.states.filter((state) => state.kind === "accept").map((state) => state.id);
  const canReachAccept = new Set<string>(accepting);
  const reverseQueue = [...accepting];
  while (reverseQueue.length > 0) {
    const current = reverseQueue.shift()!;
    for (const prev of rev.get(current) ?? []) {
      if (!canReachAccept.has(prev)) { canReachAccept.add(prev); reverseQueue.push(prev); }
    }
  }
  const selfLoops = [...reachable].filter((id) => (adj.get(id) ?? []).includes(id)).sort();
  const hasAccept = accepting.length > 0;
  const productiveSet = hasAccept ? canReachAccept : reachable;
  const productiveCycles = [...reachable].filter((id) => productiveSet.has(id) && onCycle(id, adj, productiveSet)).sort();
  const trapped = hasAccept ? new Set(ast.states.filter((state) => reachable.has(state.id) && !canReachAccept.has(state.id)).map((state) => state.id)) : new Set<string>();
  const livelockCycles = [...trapped].filter((id) => onCycle(id, adj, trapped)).sort();
  return {
    unreachableStates, sinkStates, selfLoops, productiveCycles, livelockCycles,
    deadlockFree: sinkStates.length === 0,
    allReachable: unreachableStates.length === 0,
  };
}

function onCycle(start: string, adj: Map<string, string[]>, allowed: Set<string>): boolean {
  const stack = [...(adj.get(start) ?? [])];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === start) return true;
    if (seen.has(current) || !allowed.has(current)) continue;
    seen.add(current);
    for (const nextState of adj.get(current) ?? []) stack.push(nextState);
  }
  return false;
}
