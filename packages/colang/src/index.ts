import { ColangCompileError, MAX_EPOCH_STEPS, type ColangEpochStep, type ColangEpochTrace, type ColangError, type SmDocumentOut } from "./types.ts";
import { parseColang as parseAst, type ColangAst } from "./parser.ts";
import { verifyColang } from "./verify.ts";
import { emitSmDocument } from "./emit-sm.ts";

export * from "./types.ts";
export type { ColangAst, ColangEdge, ColangState, MetaEntry } from "./parser.ts";
export { lex } from "./lexer.ts";
export type { Token, TokenType } from "./lexer.ts";
export { canonicalSmText, sha256Hex } from "./emit-sm.ts";

export type ParseResult = { ok: true; ast: ColangAst } | { ok: false; errors: ColangError[] };

export type CompileResult =
  | {
      ok: true;
      document: SmDocumentOut;
      canonicalSm: string;
      identity: string;
      diagnostics: ColangDiagnostics;
    }
  | { ok: false; errors: ColangError[] };

function toErrors(error: unknown): ColangError[] {
  if (error instanceof ColangCompileError) return [error.toError()];
  return [{ code: "E_SYNTAX", message: error instanceof Error ? error.message : String(error) }];
}

export function parseColang(source: string): ParseResult {
  try {
    return { ok: true, ast: parseAst(source) };
  } catch (error) {
    return { ok: false, errors: toErrors(error) };
  }
}

export function compileColangToSm(source: string): CompileResult {
  try {
    const ast = parseAst(source);
    const verified = verifyColang(ast);
    const emitted = emitSmDocument(ast, verified);
    return { ok: true, document: emitted.document, canonicalSm: emitted.canonicalSm, identity: emitted.identity, diagnostics: verified.diagnostics };
  } catch (error) {
    return { ok: false, errors: toErrors(error) };
  }
}

export type EpochRunResult = { ok: true; trace: ColangEpochTrace; document?: SmDocumentOut } | { ok: false; errors: ColangError[] };

export function stepSmEpochs(document: SmDocumentOut, inputs: readonly string[]): EpochRunResult {
  if (!Array.isArray(inputs)) return { ok: false, errors: [{ code: "E_SYNTAX", message: "Inputs must be an array." }] };
  if (inputs.length > MAX_EPOCH_STEPS) return { ok: false, errors: [{ code: "E_SIZE_CAP", message: `Epoch input sequence exceeds ${MAX_EPOCH_STEPS}.` }] };
  const stateById = new Map(document.states.map((s) => [s.id, s]));
  const stateMeta = (document.extensions?.moore as { stateMeta?: Record<string, { kind?: string }> } | undefined)?.stateMeta ?? {};
  const edgeMap = new Map<string, SmDocumentOut["transitions"][number]>();
  for (const transition of document.transitions) {
    const key = `${transition.from}\u0000${transition.event}`;
    if (edgeMap.has(key)) {
      return { ok: false, errors: [{ code: "E_NONDETERMINISTIC_EDGE", message: `Duplicate transition for (${transition.from}, ${transition.event}); delta must be deterministic.` }] };
    }
    edgeMap.set(key, transition);
  }
  let cur = stateById.get(document.initialState);
  if (!cur) return { ok: false, errors: [{ code: "E_SM_VALIDATION", message: `Initial state "${document.initialState}" not found.` }] };
  const outputs = [cur.output];
  const epochs: ColangEpochStep[] = [];
  for (let i = 0; i < inputs.length; i += 1) {
    const input = inputs[i]!;
    const edge = edgeMap.get(`${cur.id}\u0000${input}`);
    if (!edge) return { ok: false, errors: [{ code: "E_SYNTAX", message: `No transition from "${cur.id}" on event "${input}" at epoch ${i + 1}.` }] };
    const next = stateById.get(edge.to)!;
    outputs.push(next.output);
    epochs.push({
      epoch: i + 1, from: cur.id, input, to: next.id, output: next.output,
      ...(edge.action ? { action: edge.action } : {}),
      kind: (stateMeta[next.id]?.kind ?? next.kind) as ColangEpochStep["kind"],
      selfRecursive: next.id === cur.id, accepted: next.kind === "accept",
    });
    cur = next;
  }
  return { ok: true, trace: { machine: document.name, initialState: document.initialState, initialOutput: outputs[0]!, inputs: [...inputs], outputs, epochs, finalState: cur.id, finalOutput: cur.output, accepted: cur.kind === "accept" } };
}

export function runColangEpochs(source: string, inputs: readonly string[]): EpochRunResult & { compiled?: CompileResult } {
  const compiled = compileColangToSm(source);
  if (!compiled.ok) return compiled;
  const run = stepSmEpochs(compiled.document, inputs);
  return run.ok ? { ...run, document: compiled.document, compiled } : run;
}
