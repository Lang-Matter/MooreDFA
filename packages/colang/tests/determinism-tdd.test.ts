import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  canonicalSmText,
  compileColangToSm,
  lex,
  MAX_COLANG_BYTES,
  MAX_COLANG_STATES,
  MAX_COLANG_TRANSITIONS,
  MAX_EPOCH_STEPS,
  MAX_EVENT_LENGTH,
  MAX_INDENT_DEPTH,
  MAX_NAME_LENGTH,
  MAX_OUTPUT_LENGTH,
  MAX_STRING_LENGTH,
  runColangEpochs,
  sha256Hex,
  stepSmEpochs,
  type ColangErrorCode,
} from "../src/index.ts";
import { AutomatonDebuggerStore } from "../../debugger/debugger-service/src/nl-automaton-compiler.ts";
import {
  canonicalSmText as smCanonicalSmText,
  importSmText,
  smIdentity,
  validateSmDocument,
  validateSmText,
} from "../../debugger/debugger-service/src/sm-filetype.ts";

/** Deterministic Mulberry32 PRNG so property/fuzz checks reproduce identically across CI OSes. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function randInt(rng: () => number, min: number, maxInclusive: number): number {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function shuffle<T>(rng: () => number, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randInt(rng, 0, i);
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

interface GeneratedMachine {
  name: string;
  states: Array<{ id: string; kind: "initial" | "normal" | "accept"; output: string }>;
  events: string[];
  outputs: string[];
  initialState: string;
  transitions: Array<{ from: string; event: string; to: string; action: "none" | "log" | "trace" | "breakpoint" }>;
}

function generateDeterministicMooreMachine(rng: () => number, idx: number): GeneratedMachine {
  const stateCount = randInt(rng, 2, 7);
  const eventCount = randInt(rng, 2, 5);
  const outputCount = randInt(rng, 2, 4);
  const actions: Array<"none" | "log" | "trace" | "breakpoint"> = ["none", "log", "trace", "breakpoint"];
  const events = Array.from({ length: eventCount }, (_, i) => `ev_${i}`);
  const outputs = Array.from({ length: outputCount }, (_, i) => `out_${i}`);
  const initIdx = randInt(rng, 0, stateCount - 1);
  const acceptIdx = stateCount > 1 ? (initIdx + randInt(rng, 1, stateCount - 1)) % stateCount : -1;

  const states = Array.from({ length: stateCount }, (_, i) => ({
    id: `Q_${i}`,
    kind: (i === initIdx ? "initial" : i === acceptIdx ? "accept" : "normal") as "initial" | "normal" | "accept",
    output: outputs[randInt(rng, 0, outputCount - 1)]!,
  }));

  const transitions: GeneratedMachine["transitions"] = [];
  for (const state of states) {
    // Emit a total deterministic delta(q, a) for every event in Sigma
    for (const event of events) {
      const target = states[randInt(rng, 0, stateCount - 1)]!;
      transitions.push({
        from: state.id,
        event,
        to: target.id,
        action: actions[randInt(rng, 0, actions.length - 1)]!,
      });
    }
  }

  return {
    name: `fuzz_moore_${idx}`,
    states,
    events,
    outputs,
    initialState: states[initIdx]!.id,
    transitions,
  };
}

function renderColang(
  machine: GeneratedMachine,
  opts: {
    rng?: () => number;
    indent?: 2 | 4;
    eol?: "\n" | "\r\n";
    bom?: boolean;
    withComments?: boolean;
    shuffleAlphabet?: boolean;
    shuffleOutputs?: boolean;
    shuffleStates?: boolean;
    shuffleEdges?: boolean;
  } = {},
): string {
  const unit = " ".repeat(opts.indent ?? 2);
  const eol = opts.eol ?? "\n";
  const rng = opts.rng;
  const lines: string[] = [];
  if (opts.withComments) {
    lines.push("# leading comment for identity invariance");
    lines.push("");
  }
  const orderedEvents = opts.shuffleAlphabet && rng ? shuffle(rng, machine.events) : machine.events;
  const orderedOutputs = opts.shuffleOutputs && rng ? shuffle(rng, machine.outputs) : machine.outputs;
  lines.push(`machine ${machine.name} kind moore:${opts.withComments ? "   # header comment" : ""}`);
  if (opts.withComments) lines.push(`${unit}# alphabet declaration`);
  lines.push(`${unit}alphabet [${orderedEvents.join(", ")}]${opts.withComments ? "  " : ""}`);
  lines.push(`${unit}outputs [${orderedOutputs.join(", ")}]`);

  const orderedStates = opts.shuffleStates && rng ? shuffle(rng, machine.states) : machine.states;
  for (const state of orderedStates) {
    if (opts.withComments) {
      lines.push("");
      lines.push(`${unit}# state ${state.id}`);
    }
    lines.push(`${unit}flow ${state.id}:`);
    lines.push(`${unit}${unit}output ${state.output}${opts.withComments ? "  # lambda(q)" : ""}`);
    if (state.kind !== "normal") {
      lines.push(`${unit}${unit}kind ${state.kind}`);
    }
    const edges = machine.transitions.filter((t) => t.from === state.id);
    const orderedEdges = opts.shuffleEdges && rng ? shuffle(rng, edges) : edges;
    for (const edge of orderedEdges) {
      const actionSuffix = edge.action === "none" ? "" : ` execute ${edge.action}`;
      lines.push(`${unit}${unit}match ${edge.event} -> ${edge.to}${actionSuffix}${opts.withComments ? "  # delta" : ""}`);
    }
  }
  const text = `${lines.join(eol)}${eol}`;
  return opts.bom ? `\uFEFF${text}` : text;
}

describe("Colang v0 determinism, bounds, and fuzz TDD invariants", () => {
  test("rejects guards, variables, expressions, decorators, imports, and unbounded loops with exact error codes", () => {
    const rng = makeRng(0xc01a0001);
    const forbiddenCases: ReadonlyArray<readonly [string, ColangErrorCode]> = [
      ["guard ready", "E_COLANG_V1_AMBIGUOUS"],
      ["guards [ready]", "E_COLANG_V1_AMBIGUOUS"],
      ["if ready", "E_COLANG_V1_AMBIGUOUS"],
      ["if flag == true", "E_COLANG_V1_AMBIGUOUS"],
      ["elif x != y", "E_COLANG_V1_AMBIGUOUS"],
      ["else", "E_COLANG_V1_AMBIGUOUS"],
      ["when ready", "E_COLANG_V1_AMBIGUOUS"],
      ["cond ready", "E_COLANG_V1_AMBIGUOUS"],
      ["var counter", "E_COLANG_V1_AMBIGUOUS"],
      ["var counter = 0", "E_COLANG_V1_AMBIGUOUS"],
      ["let x = 1", "E_COLANG_V1_AMBIGUOUS"],
      ["const y = 2", "E_COLANG_V1_AMBIGUOUS"],
      ["global state", "E_COLANG_V1_AMBIGUOUS"],
      ["$session_var = 1", "E_COLANG_V1_AMBIGUOUS"],
      ["@loop(max=5)", "E_COLANG_V1_AMBIGUOUS"],
      ["@parallel", "E_COLANG_V1_AMBIGUOUS"],
      ["while true", "E_TURING_LOOP"],
      ["for item", "E_TURING_LOOP"],
      ["repeat 3", "E_TURING_LOOP"],
      ["until done", "E_TURING_LOOP"],
      ["use helper", "E_TURING_LOOP"],
      ["break", "E_TURING_LOOP"],
      ["continue", "E_TURING_LOOP"],
      ["import foo", "E_FORBIDDEN_EXEC"],
      ["match ev_0 -> Q_0 if ready", "E_COLANG_V1_AMBIGUOUS"],
      ["match ev_0 -> Q_0 if ev_0 == ev_1", "E_COLANG_V1_AMBIGUOUS"],
      ["match ev_0 -> Q_0 != ev_1", "E_COLANG_V1_AMBIGUOUS"],
      ["match ev_0 -> Q_0 < 10", "E_COLANG_V1_AMBIGUOUS"],
      ["match ev_0 -> Q_0 > 0", "E_COLANG_V1_AMBIGUOUS"],
      ["...", "E_COLANG_V1_AMBIGUOUS"],
    ];

    for (let i = 0; i < forbiddenCases.length; i += 1) {
      const machine = generateDeterministicMooreMachine(rng, i);
      const [snippet, expectedCode] = forbiddenCases[i]!;
      const validSource = renderColang(machine);
      const injected = validSource.replace(
        `  flow ${machine.states[0]!.id}:\n`,
        `  flow ${machine.states[0]!.id}:\n    ${snippet}\n`,
      );
      const result = compileColangToSm(injected);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors[0]!.code).toBe(expectedCode);
      }
    }
  });

  test("MAX_EPOCH_STEPS bounds unbounded self-loops and multi-state cycles deterministically", () => {
    const selfLoopSource = `machine unbounded_self kind moore:
  alphabet [tick]
  outputs [spinning]
  flow SPIN:
    output spinning
    kind initial
    loop tick execute trace
`;
    const oscillatorSource = `machine unbounded_cycle kind moore:
  alphabet [step]
  outputs [even, odd]
  flow EVEN:
    output even
    kind initial
    match step -> ODD execute log
  flow ODD:
    output odd
    match step -> EVEN execute log
`;

    const cases = [
      {
        source: selfLoopSource,
        event: "tick",
        expectedSelfLoops: ["SPIN"],
        expectedProductiveCycles: ["SPIN"],
        expectedState: (_i: number) => "SPIN",
        expectedOutput: () => "spinning",
        expectedSelfRecursive: () => true,
      },
      {
        source: oscillatorSource,
        event: "step",
        expectedSelfLoops: [] as string[],
        expectedProductiveCycles: ["EVEN", "ODD"],
        expectedState: (i: number) => (i % 2 === 0 ? "EVEN" : "ODD"),
        expectedOutput: (i: number) => (i % 2 === 0 ? "even" : "odd"),
        expectedSelfRecursive: () => false,
      },
    ] as const;

    for (const tc of cases) {
      const compiled = compileColangToSm(tc.source);
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) continue;
      expect(compiled.diagnostics.selfLoops).toEqual([...tc.expectedSelfLoops]);
      expect(compiled.diagnostics.productiveCycles).toEqual([...tc.expectedProductiveCycles]);
      expect(compiled.diagnostics.livelockCycles).toEqual([]);

      // Exact boundary: MAX_EPOCH_STEPS (1024) succeeds cleanly with exact state/output/selfRecursive trace
      const exactInputs = Array.from({ length: MAX_EPOCH_STEPS }, () => tc.event);
      const exactRun = stepSmEpochs(compiled.document, exactInputs);
      expect(exactRun.ok).toBe(true);
      if (exactRun.ok) {
        expect(exactRun.trace.epochs.length).toBe(MAX_EPOCH_STEPS);
        expect(exactRun.trace.outputs.length).toBe(MAX_EPOCH_STEPS + 1);
        expect(exactRun.trace.outputs).toEqual(
          Array.from({ length: MAX_EPOCH_STEPS + 1 }, (_, i) => tc.expectedOutput(i)),
        );
        expect(exactRun.trace.finalState).toBe(tc.expectedState(MAX_EPOCH_STEPS));
        expect(exactRun.trace.finalOutput).toBe(tc.expectedOutput(MAX_EPOCH_STEPS));
        expect(exactRun.trace.epochs.every((e) => e.selfRecursive === tc.expectedSelfRecursive())).toBe(true);
      }

      // Over boundary: MAX_EPOCH_STEPS + 1 and 2 * MAX_EPOCH_STEPS fail closed with E_SIZE_CAP
      for (const length of [MAX_EPOCH_STEPS + 1, MAX_EPOCH_STEPS * 2]) {
        const overflowInputs = Array.from({ length }, () => tc.event);
        const overflowRun = stepSmEpochs(compiled.document, overflowInputs);
        expect(overflowRun.ok).toBe(false);
        if (!overflowRun.ok) {
          expect(overflowRun.errors[0]!.code).toBe("E_SIZE_CAP");
          expect(overflowRun.errors[0]!.message).toContain(String(MAX_EPOCH_STEPS));
        }
      }
    }
  });

  test("smIdentity and canonicalSmText are invariant across comments, whitespace, BOM, CRLF, indent, alphabet/outputs/state/edge order, and importSmText", () => {
    const rng = makeRng(0x5eed1234);
    for (let i = 0; i < 20; i += 1) {
      const machine = generateDeterministicMooreMachine(rng, i);
      const baseline = compileColangToSm(renderColang(machine));
      expect(baseline.ok).toBe(true);
      if (!baseline.ok) continue;

      const variants = [
        renderColang(machine, { rng, indent: 4 }),
        renderColang(machine, { rng, eol: "\r\n", bom: true }),
        renderColang(machine, { rng, withComments: true }),
        renderColang(machine, { rng, shuffleAlphabet: true, shuffleOutputs: true }),
        renderColang(machine, {
          rng,
          shuffleAlphabet: true,
          shuffleOutputs: true,
          shuffleStates: true,
          shuffleEdges: true,
          withComments: true,
          eol: "\r\n",
        }),
        renderColang(machine, {
          rng,
          indent: 4,
          shuffleAlphabet: true,
          shuffleOutputs: true,
          shuffleStates: true,
          shuffleEdges: true,
          bom: true,
          withComments: true,
        }),
      ];

      for (const variant of variants) {
        const compiled = compileColangToSm(variant);
        expect(compiled.ok).toBe(true);
        if (!compiled.ok) continue;
        expect(compiled.canonicalSm).toBe(baseline.canonicalSm);
        expect(compiled.identity).toBe(baseline.identity);
        expect(smIdentity(compiled.document)).toBe(baseline.identity);
        expect(smCanonicalSmText(compiled.document)).toBe(baseline.canonicalSm);
        expect(canonicalSmText(compiled.document)).toBe(baseline.canonicalSm);
        expect(sha256Hex(compiled.canonicalSm)).toBe(createHash("sha256").update(baseline.canonicalSm, "utf8").digest("hex"));

        const imported = importSmText(compiled.canonicalSm);
        expect(imported.ok).toBe(true);
        if (imported.ok) {
          expect(imported.canonicalSm).toBe(baseline.canonicalSm);
          expect(imported.identity).toBe(baseline.identity);
        }
      }
    }
  });

  test("property suite: 32 random Moore machines match independent input oracle (Q, Sigma, Gamma, delta, lambda, q0, action) and .sm parity", () => {
    const rng = makeRng(0xdeadbeef);
    for (let i = 0; i < 32; i += 1) {
      const machine = generateDeterministicMooreMachine(rng, i);
      const source = renderColang(machine, {
        rng,
        shuffleAlphabet: true,
        shuffleOutputs: true,
        shuffleStates: true,
        shuffleEdges: true,
      });
      const compiled = compileColangToSm(source);
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) continue;

      const doc = compiled.document;
      const docValidation = validateSmDocument(doc);
      expect(docValidation.valid).toBe(true);
      expect(docValidation.errors).toEqual([]);
      expect(validateSmText(compiled.canonicalSm).valid).toBe(true);

      const imported = importSmText(compiled.canonicalSm);
      expect(imported.ok).toBe(true);
      if (imported.ok) {
        expect(imported.canonicalSm).toBe(compiled.canonicalSm);
        expect(imported.identity).toBe(compiled.identity);
      }

      // Independent oracle derived strictly from generated `machine` input (never from `compiled.document`)
      const expectedQ = new Set(machine.states.map((s) => s.id));
      const expectedSigma = new Set(machine.events);
      const expectedGamma = new Set(machine.outputs);
      const expectedInitial = machine.initialState;
      const expectedKind = new Map(machine.states.map((s) => [s.id, s.kind]));
      const expectedLambda = new Map(machine.states.map((s) => [s.id, s.output]));
      const expectedEdge = new Map(
        machine.transitions.map((t) => [
          `${t.from}\u0000${t.event}`,
          { to: t.to, action: t.action === "none" ? undefined : t.action },
        ]),
      );

      // Assert exact tuple parity against compiled output
      const actualQ = new Set(doc.states.map((s) => s.id));
      const actualSigma = new Set(doc.events);
      const actualGamma = new Set((doc.extensions.moore as { outputAlphabet: string[] }).outputAlphabet);
      expect(actualQ).toEqual(expectedQ);
      expect(actualSigma).toEqual(expectedSigma);
      expect(actualGamma).toEqual(expectedGamma);
      expect(doc.initialState).toBe(expectedInitial);
      expect(doc.states.filter((s) => s.kind === "initial").map((s) => s.id)).toEqual([expectedInitial]);

      for (const state of doc.states) {
        expect(state.kind).toBe(expectedKind.get(state.id)!);
        expect(state.output).toBe(expectedLambda.get(state.id)!);
      }

      const seenEdges = new Set<string>();
      for (const edge of doc.transitions) {
        const key = `${edge.from}\u0000${edge.event}`;
        expect(seenEdges.has(key)).toBe(false);
        seenEdges.add(key);
        const expected = expectedEdge.get(key);
        expect(expected).toBeDefined();
        expect(edge.to).toBe(expected!.to);
        expect(edge.action).toBe(expected!.action);
      }
      expect(seenEdges.size).toBe(expectedEdge.size);

      // Replay random input word w of length 24 against the independent `machine` oracle
      const word = Array.from({ length: 24 }, () => machine.events[randInt(rng, 0, machine.events.length - 1)]!);
      const run1 = runColangEpochs(source, word);
      const run2 = runColangEpochs(source, word);
      expect(run1.ok).toBe(true);
      expect(run2.ok).toBe(true);
      if (!run1.ok || !run2.ok) continue;
      expect(JSON.stringify(run1.trace)).toBe(JSON.stringify(run2.trace));

      let cur = expectedInitial;
      expect(run1.trace.initialState).toBe(expectedInitial);
      expect(run1.trace.outputs[0]).toBe(expectedLambda.get(expectedInitial));
      for (let step = 0; step < word.length; step += 1) {
        const expected = expectedEdge.get(`${cur}\u0000${word[step]!}`)!;
        expect(run1.trace.epochs[step]!.from).toBe(cur);
        expect(run1.trace.epochs[step]!.to).toBe(expected.to);
        expect(run1.trace.epochs[step]!.action).toBe(expected.action);
        expect(run1.trace.epochs[step]!.output).toBe(expectedLambda.get(expected.to));
        expect(run1.trace.outputs[step + 1]).toBe(expectedLambda.get(expected.to));
        expect(run1.trace.epochs[step]!.selfRecursive).toBe(expected.to === cur);
        expect(run1.trace.epochs[step]!.accepted).toBe(expectedKind.get(expected.to) === "accept");
        cur = expected.to;
      }
      expect(run1.trace.finalState).toBe(cur);
      expect(run1.trace.finalOutput).toBe(expectedLambda.get(cur));
      expect(run1.trace.accepted).toBe(expectedKind.get(cur) === "accept");

      // Injecting a duplicate (from, event) edge MUST fail closed with E_NONDETERMINISTIC_EDGE
      const escapedEvent = machine.events[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const dupSource = source.replace(
        new RegExp(`(match ${escapedEvent} -> [^\\n]+)`),
        `$1\n    match ${machine.events[0]!} -> ${machine.states[0]!.id}`,
      );
      const dupCompiled = compileColangToSm(dupSource);
      expect(dupCompiled.ok).toBe(false);
      if (!dupCompiled.ok) {
        expect(dupCompiled.errors[0]!.code).toBe("E_NONDETERMINISTIC_EDGE");
      }
    }
  });

  test("MAX_COLANG_BYTES boundary accepts exactly cap and rejects cap + 1", () => {
    const base = "machine bytes_cap kind moore:\n  alphabet [go]\n  outputs [idle]\n  flow START:\n    output idle\n    kind initial\n";
    const pad = (total: number) => base + "#" + "x".repeat(total - base.length - 1);
    expect(compileColangToSm(pad(MAX_COLANG_BYTES)).ok).toBe(true);
    const over = compileColangToSm(pad(MAX_COLANG_BYTES + 1));
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.errors[0]!.code).toBe("E_SIZE_CAP");
  });

  test("MAX_COLANG_STATES boundary accepts cap and rejects cap + 1", () => {
    const build = (count: number) => `machine states_cap kind moore:\n  alphabet [go]\n  outputs [idle]\n` +
      Array.from({ length: count }, (_, i) => `  flow S${i}:\n    output idle\n${i === 0 ? "    kind initial\n" : ""}`).join("");
    expect(compileColangToSm(build(MAX_COLANG_STATES)).ok).toBe(true);
    const over = compileColangToSm(build(MAX_COLANG_STATES + 1));
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.errors[0]!.code).toBe("E_SIZE_CAP");
  });

  test("MAX_COLANG_TRANSITIONS boundary accepts cap and rejects cap + 1", () => {
    const build = (count: number) => {
      const events = Array.from({ length: count }, (_, i) => `e${i}`);
      return `machine trans_cap kind moore:\n  alphabet [${events.join(", ")}]\n  outputs [idle]\n` +
        `  flow S0:\n    output idle\n    kind initial\n` +
        events.map((event) => `    match ${event} -> S1\n`).join("") +
        `  flow S1:\n    output idle\n`;
    };
    expect(compileColangToSm(build(MAX_COLANG_TRANSITIONS)).ok).toBe(true);
    const over = compileColangToSm(build(MAX_COLANG_TRANSITIONS + 1));
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.errors[0]!.code).toBe("E_SIZE_CAP");
  });

  test("MAX_INDENT_DEPTH boundary accepts cap and rejects cap + 1", () => {
    const linesFor = (depth: number) => Array.from({ length: depth + 1 }, (_, i) => `${"  ".repeat(i)}x${i}`).join("\n");
    expect(() => lex(linesFor(MAX_INDENT_DEPTH))).not.toThrow();
    let caught: any = null;
    try { lex(linesFor(MAX_INDENT_DEPTH + 1)); } catch (err) { caught = err; }
    expect(caught).not.toBeNull();
    expect(caught.code).toBe("E_SIZE_CAP");
  });

  test("MAX_NAME_LENGTH, MAX_OUTPUT_LENGTH, MAX_EVENT_LENGTH and MAX_STRING_LENGTH boundaries", () => {
    const mk = (name: string, output: string, event: string, desc = "ok") =>
      `machine ${name} kind moore:\n  meta:\n    description: "${desc}"\n  alphabet [${event}]\n  outputs [${output}]\n  flow START:\n    output ${output}\n    kind initial\n`;
    const nameOk = "n" + "a".repeat(MAX_NAME_LENGTH - 1);
    const nameBad = "n" + "a".repeat(MAX_NAME_LENGTH);
    expect(compileColangToSm(mk(nameOk, "out", "ev")).ok).toBe(true);
    let r = compileColangToSm(mk(nameBad, "out", "ev"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe("E_SIZE_CAP");

    const outOk = "o".repeat(MAX_OUTPUT_LENGTH);
    const outBad = "o".repeat(MAX_OUTPUT_LENGTH + 1);
    expect(compileColangToSm(mk("m", outOk, "ev")).ok).toBe(true);
    r = compileColangToSm(mk("m", outBad, "ev"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe("E_SIZE_CAP");

    const evOk = "e".repeat(MAX_EVENT_LENGTH);
    const evBad = "e".repeat(MAX_EVENT_LENGTH + 1);
    expect(compileColangToSm(mk("m", "out", evOk)).ok).toBe(true);
    r = compileColangToSm(mk("m", "out", evBad));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe("E_SIZE_CAP");

    const strOk = "s".repeat(MAX_STRING_LENGTH);
    const strBad = "s".repeat(MAX_STRING_LENGTH + 1);
    expect(compileColangToSm(mk("m", "out", "ev", strOk)).ok).toBe(true);
    r = compileColangToSm(mk("m", "out", "ev", strBad));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe("E_SIZE_CAP");
  });

  test("rejects duplicate state kind and duplicate pause declarations", () => {
    const base = `machine dup kind moore:
  alphabet [go]
  outputs [idle]
  flow START:
    output idle
    kind initial
`;
    const dupKind = compileColangToSm(base + "    kind normal\n");
    expect(dupKind.ok).toBe(false);
    if (!dupKind.ok) expect(dupKind.errors[0]!.code).toBe("E_SYNTAX");
    const dupPause = compileColangToSm(base + "    pause [Bash]\n    pause [Edit]\n");
    expect(dupPause.ok).toBe(false);
    if (!dupPause.ok) expect(dupPause.errors[0]!.code).toBe("E_SYNTAX");
  });

  test("stepSmEpochs rejects documents with duplicate (from, event) transitions and NUL strings are forbidden", () => {
    const compiled = compileColangToSm(`machine det kind moore:
  alphabet [go]
  outputs [idle]
  flow START:
    output idle
    kind initial
    match go -> START
`);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const dupDoc = JSON.parse(JSON.stringify(compiled.document));
    dupDoc.transitions.push({ ...dupDoc.transitions[0], to: "START" });
    const run = stepSmEpochs(dupDoc, ["go"]);
    expect(run.ok).toBe(false);
    if (!run.ok) expect(run.errors[0]!.code).toBe("E_NONDETERMINISTIC_EDGE");
    const nul = compileColangToSm(`machine nulbad kind moore:
  meta:
    description: "a\u0000javascript:alert(1)"
  alphabet [go]
  outputs [idle]
  flow START:
    output idle
    kind initial
`);
    expect(nul.ok).toBe(false);
    if (!nul.ok) expect(nul.errors[0]!.code).toBe("E_SYNTAX");
  });

  test("sha256Hex matches node:crypto across block boundaries and multibyte UTF-8", () => {
    const inputs = [
      "", "a".repeat(55), "a".repeat(56), "a".repeat(64), "a".repeat(119), "a".repeat(120),
      "héllo — 日本語 — 🚀".repeat(7),
    ];
    for (const input of inputs) {
      expect(sha256Hex(input)).toBe(createHash("sha256").update(input, "utf8").digest("hex"));
    }
  });

  test("emits gate/error/pause/meta/state alias and rejects loop+match conflict, unsafe schemes and control chars", () => {
    const source = `machine advanced kind moore:
  meta:
    owner: qa-reviewer
    c4_layer: 3
  alphabet [go, back]
  outputs [idle, gateout, errout]
  flow START:
    output idle
    kind initial
    match go -> GATE
  state GATE:
    output gateout
    kind gate
    pause [Bash, Edit]
    loop back execute trace
    match go -> ERR
  flow ERR:
    output errout
    kind error
`;
    const compiled = compileColangToSm(source);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const moore = compiled.document.extensions.moore as any;
    expect(moore.meta.owner).toBe("qa-reviewer");
    expect(moore.meta.c4_layer).toBe(3);
    expect(moore.stateMeta.GATE.kind).toBe("gate");
    expect(moore.stateMeta.GATE.breakpointTools).toEqual(["Bash", "Edit"]);
    expect(moore.stateMeta.ERR.kind).toBe("error");
    expect(compiled.diagnostics.selfLoops).toEqual(["GATE"]);

    const conflict = compileColangToSm(`machine conflict kind moore:
  alphabet [tick]
  outputs [idle]
  flow A:
    output idle
    kind initial
    loop tick execute log
    match tick -> A
`);
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.errors[0]!.code).toBe("E_NONDETERMINISTIC_EDGE");

    for (const bad of ["\u0001javascript:alert(1)", "//evil.example/path", "HTTPS://evil.example"]) {
      const evil = compileColangToSm(`machine evil kind moore:
  meta:
    description: "${bad}"
  alphabet [go]
  outputs [idle]
  flow START:
    output idle
    kind initial
`);
      expect(evil.ok, bad).toBe(false);
      if (!evil.ok) expect(evil.errors[0]!.code).toBe("E_FORBIDDEN_EXEC");
    }
  });

  test("runtime-vs-spec parity: stepSmEpochs trace matches AutomatonDebuggerStore stepping", () => {
    const rng = makeRng(0x9a717);
    for (let i = 0; i < 8; i += 1) {
      const machine = generateDeterministicMooreMachine(rng, 100 + i);
      const compiled = compileColangToSm(renderColang(machine));
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) continue;
      const store = new AutomatonDebuggerStore(":memory:");
      const saved = store.compileStructuredAndSave({
        name: machine.name,
        machineKind: "moore",
        initialState: machine.initialState,
        states: machine.states.map((s) => ({ id: s.id, label: s.id, kind: s.kind, output: s.output, description: s.id, breakpointTools: [] })),
        transitions: machine.transitions.map((t) => ({ from: t.from, to: t.to, event: t.event, action: t.action === "none" ? undefined : t.action, breakpoint: false })),
      });
      const word = Array.from({ length: 12 }, () => machine.events[randInt(rng, 0, machine.events.length - 1)]!);
      const specRun = stepSmEpochs(compiled.document, word);
      expect(specRun.ok).toBe(true);
      if (!specRun.ok) continue;
      for (let step = 0; step < word.length; step += 1) {
        const runtime = store.step(saved.automatonId, { event: word[step]! });
        const epoch = specRun.trace.epochs[step]!;
        expect(runtime.frame.fromState).toBe(epoch.from);
        expect(runtime.frame.toState).toBe(epoch.to);
        expect(runtime.frame.event).toBe(epoch.input);
        expect(runtime.automaton.currentState).toBe(epoch.to);
      }
      expect(store.getAutomaton(saved.automatonId)!.currentState).toBe(specRun.trace.finalState);
      store.close();
    }
  });
});
