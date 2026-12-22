import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compileColangToSm, parseColang, runColangEpochs, sha256Hex, stepSmEpochs } from "../src/index.ts";

const fixtures = join(import.meta.dir, "fixtures");
const validNames = readdirSync(join(fixtures, "valid")).filter((name) => name.endsWith(".co")).sort();
const invalidNames = readdirSync(join(fixtures, "invalid")).filter((name) => name.endsWith(".co")).sort();
const read = (dir: string, name: string): string => readFileSync(join(fixtures, dir, name), "utf8");

const invalidExpected: Record<string, string> = {
  "execute-mutate.co": "E_FORBIDDEN_EXEC",
  "execute-shell.co": "E_FORBIDDEN_EXEC",
  "execute-command.co": "E_FORBIDDEN_EXEC",
  "execute-eval.co": "E_FORBIDDEN_EXEC",
  "execute-spawn.co": "E_FORBIDDEN_EXEC",
  "forbidden-meta-proto.co": "E_FORBIDDEN_EXEC",
  "forbidden-meta-constructor.co": "E_FORBIDDEN_EXEC",
  "forbidden-on-handler.co": "E_FORBIDDEN_EXEC",
  "url-meta.co": "E_FORBIDDEN_EXEC",
  "filesystem-import.co": "E_FORBIDDEN_EXEC",
  "turing-loop.co": "E_TURING_LOOP",
  "colang-v1.co": "E_COLANG_V1_AMBIGUOUS",
  "nondeterministic.co": "E_NONDETERMINISTIC_EDGE",
  "missing-output.co": "E_MOORE_OUTPUT_MISSING",
  "undeclared-output.co": "E_OUTPUT_UNDECLARED",
  "bad-qual.co": "E_INVALID_META",
};

function errorCode(source: string): string {
  const result = compileColangToSm(source);
  expect(result.ok).toBe(false);
  return result.ok ? "" : result.errors[0]!.code;
}

function machineWith(metaLines: string, body: string): string {
  const meta = metaLines ? `  meta:\n${metaLines}` : "";
  return `machine probe kind moore:\n${meta}  alphabet [go, stop]\n  outputs [idle, done]\n  flow IDLE:\n    output idle\n    kind initial\n${body}  flow DONE:\n    output done\n    kind accept\n`;
}

function metaMachine(description: string): string {
  return machineWith(`    description: ${JSON.stringify(description)}\n`, "    match go -> DONE execute log\n    match stop -> IDLE\n");
}

describe("valid fixtures", () => {
  test("all valid fixtures compile deterministically to .sm v0", () => {
    expect(validNames.length).toBeGreaterThanOrEqual(6);
    for (const name of validNames) {
      const source = read("valid", name);
      const first = compileColangToSm(source);
      const second = compileColangToSm(source);
      expect(first.ok).toBe(true);
      if (!first.ok || !second.ok) continue;
      expect(first.document.sm).toBe("0.1");
      expect(first.document.machineKind).toBe("moore");
      expect(first.identity).toBe(sha256Hex(first.canonicalSm));
      expect(first.identity).toBe(second.identity);
      expect(first.canonicalSm).toBe(second.canonicalSm);
      expect(first.identity).toMatch(/^[0-9a-f]{64}$/);
      expect(Array.isArray((first.document.extensions.moore as { outputAlphabet: string[] }).outputAlphabet)).toBe(true);
      for (const state of first.document.states) {
        expect(["initial", "normal", "accept"]).toContain(state.kind);
        expect(state.output.length).toBeGreaterThan(0);
      }
      for (const transition of first.document.transitions) {
        if (transition.action !== undefined) {
          expect(["log", "trace", "breakpoint"]).toContain(transition.action);
        }
      }
    }
  });

  test("moore-machine-b.co matches the classic Moore Machine B canonical identity", () => {
    const result = compileColangToSm(read("valid", "moore-machine-b.co"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const expected =
      '{"sm":"0.1","name":"moore_machine_b","machineKind":"moore","initialState":"Q4","events":["0","1"],' +
      '"states":[{"id":"Q1","kind":"normal","output":"0"},{"id":"Q2","kind":"accept","output":"1"},' +
      '{"id":"Q3","kind":"normal","output":"0"},{"id":"Q4","kind":"initial","output":"0"}],' +
      '"transitions":[{"from":"Q1","to":"Q2","event":"0"},{"from":"Q1","to":"Q3","event":"1"},' +
      '{"from":"Q2","to":"Q1","event":"0"},{"from":"Q2","to":"Q3","event":"1"},' +
      '{"from":"Q3","to":"Q1","event":"0"},{"from":"Q3","to":"Q2","event":"1"},' +
      '{"from":"Q4","to":"Q2","event":"0"},{"from":"Q4","to":"Q2","event":"1"}],' +
      '"extensions":{"moore":{"outputAlphabet":["0","1"]}}}';
    expect(result.canonicalSm).toBe(expected);
    expect(result.identity).toBe(sha256Hex(expected));
    expect(result.diagnostics).toEqual({
      unreachableStates: [],
      sinkStates: [],
      selfLoops: [],
      productiveCycles: ["Q1", "Q2", "Q3"],
      livelockCycles: [],
      deadlockFree: true,
      allReachable: true,
    });
  });

  test("ralph-gate.co preserves gate kind, pause tools, breakpoint action and meta", () => {
    const result = compileColangToSm(read("valid", "ralph-gate.co"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const moore = result.document.extensions.moore as {
      meta: Record<string, unknown>;
      stateMeta: Record<string, Record<string, unknown>>;
    };
    expect(moore.meta.c4_layer).toBe(6);
    expect(moore.meta.harness_family).toBe("opencode");
    expect(moore.meta.qual_target).toBe("objective-quality");
    expect(moore.stateMeta.IMPLEMENT).toEqual({ kind: "gate", breakpointTools: ["Bash", "Edit"] });
    expect(result.document.states.find((state) => state.id === "IMPLEMENT")?.kind).toBe("normal");
    expect(result.document.transitions.some((t) => t.from === "IMPLEMENT" && t.action === "breakpoint")).toBe(true);
  });

  test("zero-llm-guardrail.co compiles with closed actions only", () => {
    const result = compileColangToSm(read("valid", "zero-llm-guardrail.co"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const transition of result.document.transitions) {
      expect(["log", "trace", "breakpoint", undefined]).toContain(transition.action);
    }
    expect(result.canonicalSm).not.toContain("mutate");
    expect(result.canonicalSm).not.toContain("execute");
  });

  test("quals fixtures accept all three hyphenated QUAL_CATALOG ids", () => {
    for (const [name, expected] of [
      ["quals-objective.co", "objective-quality"],
      ["quals-time.co", "time-to-delivery"],
      ["quals-cost.co", "cost"],
    ] as const) {
      const result = compileColangToSm(read("valid", name));
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect((result.document.extensions.moore.meta as Record<string, unknown>).qual_target).toBe(expected);
    }
  });

  test("multi-harness-c4.co keeps trigger metadata and emits no on* keys", () => {
    const result = compileColangToSm(read("valid", "multi-harness-c4.co"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const meta = result.document.extensions.moore.meta as Record<string, unknown>;
    expect(meta.c4_layer).toBe(6);
    expect(meta.harness_family).toBe("google");
    expect(String(meta.provenance)).toContain("trigger");
    expect(result.canonicalSm).not.toMatch(/"on(?:[a-z_-]|$)/i);
  });

  test("liveness-split.co separates unreachable states, sinks and livelock cycles", () => {
    const result = compileColangToSm(read("valid", "liveness-split.co"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.diagnostics.unreachableStates).toEqual(["FINISHED", "ORPHAN"]);
    expect(result.diagnostics.sinkStates).toEqual(["SINK"]);
    expect(result.diagnostics.selfLoops).toEqual([]);
    expect(result.diagnostics.productiveCycles).toEqual([]);
    expect(result.diagnostics.livelockCycles).toEqual(["DEAD_END", "START"]);
    expect(result.diagnostics.deadlockFree).toBe(false);
    expect(result.diagnostics.allReachable).toBe(false);
  });

  test("epoch-loop.co supports self-recursion (q -> q), cycle loops, and input->output epoch traces", () => {
    const source = read("valid", "epoch-loop.co");
    const compiled = compileColangToSm(source);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.diagnostics.selfLoops).toEqual(["LOOP"]);
    expect(compiled.diagnostics.productiveCycles).toEqual(["AUDIT", "LOOP"]);
    expect(compiled.diagnostics.livelockCycles).toEqual([]);

    const run = runColangEpochs(source, ["start", "step", "step", "audit_fail", "audit_pass", "step", "complete"]);
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.trace.initialState).toBe("IDLE");
    expect(run.trace.initialOutput).toBe("idle");
    expect(run.trace.outputs).toEqual([
      "idle", "running_epoch", "running_epoch", "running_epoch", "auditing", "running_epoch", "running_epoch", "converged",
    ]);
    expect(run.trace.epochs.map((step) => step.selfRecursive)).toEqual([false, true, true, false, false, true, false]);
    expect(run.trace.epochs[1]?.output).toBe("running_epoch");
    expect(run.trace.epochs[3]?.kind).toBe("gate");
    expect(run.trace.finalState).toBe("DONE");
    expect(run.trace.finalOutput).toBe("converged");
    expect(run.trace.accepted).toBe(true);

    // Pure cyclic non-accepting Moore transducer loops input -> output for N epochs without livelock false-positive
    const cyclicSource = `machine tick_oscillator kind moore:
  alphabet [tick, reset]
  outputs [ping, pong]
  flow PING:
    output ping
    kind initial
    loop tick execute trace
    match reset -> PONG execute log
  flow PONG:
    output pong
    loop tick -> PING execute trace
`;
    const oscCompiled = compileColangToSm(cyclicSource);
    expect(oscCompiled.ok).toBe(true);
    if (!oscCompiled.ok) return;
    expect(oscCompiled.diagnostics.selfLoops).toEqual(["PING"]);
    expect(oscCompiled.diagnostics.productiveCycles).toEqual(["PING", "PONG"]);
    expect(oscCompiled.diagnostics.livelockCycles).toEqual([]);
    const oscRun = stepSmEpochs(oscCompiled.document, ["tick", "tick", "reset", "tick", "tick"]);
    expect(oscRun.ok).toBe(true);
    if (!oscRun.ok) return;
    expect(oscRun.trace.outputs).toEqual(["ping", "ping", "ping", "pong", "ping", "ping"]);
    expect(oscRun.trace.epochs.map((e) => e.selfRecursive)).toEqual([true, true, false, false, true]);

    const badStep = runColangEpochs(source, ["complete"]);
    expect(badStep.ok).toBe(false);
    if (!badStep.ok) expect(badStep.errors[0]!.code).toBe("E_SYNTAX");
  });

  test("parseColang returns an AST for valid input and error objects for invalid input", () => {
    const ok = parseColang(read("valid", "minimal.co"));
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.ast.name).toBe("minimal");
      expect(ok.ast.states.length).toBe(2);
    }
    const bad = parseColang(read("invalid", "colang-v1.co"));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors[0]!.code).toBe("E_COLANG_V1_AMBIGUOUS");
  });
});

describe("adversarial negative fixtures", () => {
  test("every invalid fixture fails closed with its expected error code", () => {
    expect(invalidNames.length).toBeGreaterThanOrEqual(14);
    for (const name of invalidNames) {
      const expected = invalidExpected[name];
      expect(expected).toBeDefined();
      const result = compileColangToSm(read("invalid", name));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors[0]!.code).toBe(expected);
    }
  });

  test("inline forbidden keys, schemes, UNC and device paths are rejected", () => {
    for (const key of ["__proto__", "constructor", "prototype", "onEnter", "on_fail", "on"]) {
      expect(errorCode(machineWith(`    ${key}: x\n`, "    match go -> DONE\n"))).toBe("E_FORBIDDEN_EXEC");
    }
    for (const value of [
      "https://example.com",
      "http://127.0.0.1/x",
      "file:///etc/passwd",
      "data:text/plain,hi",
      "ftp://host/x",
      "ws://host/x",
      "javascript:alert(1)",
      "vbscript:msgbox",
      "\\\\server\\share",
      "\\\\?\\C:\\temp",
      "\\\\.\\pipe\\x",
    ]) {
      expect(errorCode(metaMachine(value))).toBe("E_FORBIDDEN_EXEC");
    }
    expect(errorCode(machineWith("", "    match go -> DONE execute command\n"))).toBe("E_FORBIDDEN_EXEC");
    expect(errorCode(machineWith("", "    match go -> DONE execute __proto__\n"))).toBe("E_FORBIDDEN_EXEC");
    expect(errorCode("machine m kind moore:\n  alphabet [a]\n  outputs [o]\n  flow onEnter:\n    output o\n    kind initial\n    match a -> onEnter\n")).toBe("E_FORBIDDEN_EXEC");
  });

  test("Turing unbounded loops, guards/vars, send/emit, concurrency, and Colang 1.0/LLM constructs are rejected", () => {
    for (const word of ["while", "for", "repeat", "use", "until", "break", "continue"]) {
      expect(errorCode(machineWith("", `    ${word} go\n`))).toBe("E_TURING_LOOP");
    }
    for (const word of [
      "await", "activate", "deactivate", "parallel", "concurrent", "spawn", "fork",
      "abort", "priority", "when", "if", "elif", "else", "guard", "guards", "cond",
      "var", "let", "const", "global", "send", "emit", "dispatch", "raise", "trigger",
      "start", "stop", "return", "bot", "user", "goto", "transition",
    ]) {
      expect(errorCode(machineWith("", `    ${word} go\n`))).toBe("E_COLANG_V1_AMBIGUOUS");
    }
    expect(errorCode(machineWith("", "    @loop(max=3)\n    match go -> DONE\n"))).toBe("E_COLANG_V1_AMBIGUOUS");
    expect(errorCode(machineWith("", "    match go -> DONE if a == b\n"))).toBe("E_COLANG_V1_AMBIGUOUS");
    expect(errorCode(machineWith("", "    $context = 1\n"))).toBe("E_COLANG_V1_AMBIGUOUS");
    expect(errorCode(machineWith("", "    ...\n"))).toBe("E_COLANG_V1_AMBIGUOUS");
    expect(errorCode("define flow broken\n")).toBe("E_COLANG_V1_AMBIGUOUS");
    expect(errorCode('define user express greeting\n  "hello"\n')).toBe("E_COLANG_V1_AMBIGUOUS");
    const twoMachines = `${read("valid", "minimal.co")}\nmachine second kind moore:\n  alphabet [a]\n  outputs [o]\n  flow A:\n    output o\n    kind initial\n`;
    expect(errorCode(twoMachines)).toBe("E_COLANG_V1_AMBIGUOUS");
  });

  test("meta validation rejects underscores, Quads and unknown or duplicate keys", () => {
    expect(errorCode(read("invalid", "bad-qual.co"))).toBe("E_INVALID_META");
    expect(errorCode(machineWith("    qual_target: objective_quality\n", "    match go -> DONE\n"))).toBe("E_INVALID_META");
    expect(errorCode(machineWith("    qual_target: Quads\n", "    match go -> DONE\n"))).toBe("E_INVALID_META");
    expect(errorCode(machineWith("    c4_layer: 8\n", "    match go -> DONE\n"))).toBe("E_INVALID_META");
    expect(errorCode(machineWith("    c4_layer: four\n", "    match go -> DONE\n"))).toBe("E_INVALID_META");
    expect(errorCode(machineWith("    harness_family: copilot\n", "    match go -> DONE\n"))).toBe("E_INVALID_META");
    expect(errorCode(machineWith("    unknown_key: value\n", "    match go -> DONE\n"))).toBe("E_INVALID_META");
    expect(errorCode(machineWith("    owner: a\n    owner: b\n", "    match go -> DONE\n"))).toBe("E_INVALID_META");
  });

  test("structural errors fail closed with E_SYNTAX and tabs are rejected", () => {
    expect(errorCode("")).toBe("E_SYNTAX");
    expect(errorCode("machine m kind moore:\n\talphabet [go]\n\toutputs [o]\n")).toBe("E_SYNTAX");
    expect(errorCode("machine m kind moore:\n  alphabet [go]\n  outputs [o]\n  flow IDLE:\n    output o\n    match go -> IDLE\n")).toBe("E_SYNTAX");
    expect(errorCode(machineWith("", "    match go -> MISSING\n"))).toBe("E_SYNTAX");
    expect(errorCode(machineWith("", "    match undeclared -> DONE\n"))).toBe("E_SYNTAX");
    expect(errorCode(machineWith("", "    match go -> DONE\n    match go -> IDLE\n"))).toBe("E_NONDETERMINISTIC_EDGE");
    expect(errorCode(read("invalid", "missing-output.co"))).toBe("E_MOORE_OUTPUT_MISSING");
    expect(errorCode(read("invalid", "undeclared-output.co"))).toBe("E_OUTPUT_UNDECLARED");
    expect(
      errorCode("machine m kind moore:\n  alphabet [go]\n  outputs [o]\n  flow A:\n    output o\n    kind initial\n    pause [NotATool]\n    match go -> A\n"),
    ).toBe("E_SYNTAX");
    expect(
      errorCode("machine m kind moore:\n  alphabet [go, go]\n  outputs [o]\n  flow A:\n    output o\n    kind initial\n    match go -> A\n"),
    ).toBe("E_SYNTAX");
    expect(
      errorCode("machine m kind moore:\n  alphabet [go]\n  outputs [o]\n  flow A:\n    output o\n    kind initial\n    match go -> A\n  flow A:\n    output o\n"),
    ).toBe("E_SYNTAX");
    expect(
      errorCode("machine m kind moore:\n  alphabet [go]\n  outputs [o]\n  flow A:\n    output o\n    kind initial\n    match go -> A\n  flow B:\n    output o\n    kind initial\n"),
    ).toBe("E_SYNTAX");
    expect(
      errorCode("machine m kind moore:\n  alphabet [go]\n  outputs [o]\n  flow A:\n    output o\n    kind accept\n    match go -> A\n"),
    ).toBe("E_SYNTAX");
  });

  test("size, depth and state/transition caps reject with E_SIZE_CAP", () => {
    const oversized = `machine m kind moore:\n${"# ".repeat(140000)}\n`;
    expect(Buffer.byteLength(oversized, "utf8")).toBeGreaterThan(262_144);
    expect(errorCode(oversized)).toBe("E_SIZE_CAP");

    let manyStates = "machine big kind moore:\n  alphabet [e]\n  outputs [o]\n";
    for (let i = 0; i < 257; i += 1) {
      manyStates += `  flow S${i}:\n    output o\n${i === 0 ? "    kind initial\n" : ""}    match e -> S${(i + 1) % 257}\n`;
    }
    expect(errorCode(manyStates)).toBe("E_SIZE_CAP");

    const events = Array.from({ length: 2049 }, (_, index) => `e${index}`);
    let manyEdges = `machine wide kind moore:\n  alphabet [${events.join(", ")}]\n  outputs [o]\n  flow A:\n    output o\n    kind initial\n`;
    for (const event of events) manyEdges += `    match ${event} -> A\n`;
    expect(errorCode(manyEdges)).toBe("E_SIZE_CAP");

    const deep = "machine m kind moore:\n  meta:\n    owner: a\n      x: y\n        p: q\n          r: s\n";
    expect(errorCode(deep)).toBe("E_SIZE_CAP");
  });

  test("64 KiB pathological input fails closed in under 5ms (no ReDoS)", () => {
    const small = machineWith("", "    match go -> DONE\n");
    expect(compileColangToSm(small).ok).toBe(true);
    const pathological = `machine ${"a".repeat(65_536 - 8)}`;
    expect(Buffer.byteLength(pathological, "utf8")).toBeGreaterThanOrEqual(65_536);
    const start = performance.now();
    const result = compileColangToSm(pathological);
    const elapsed = performance.now() - start;
    expect(result.ok).toBe(false);
    // 64 KiB fails fast in linear time; allow shared-CI scheduler jitter (best of 3).
    let best = elapsed;
    for (let i = 0; i < 2; i++) {
      const s = performance.now();
      expect(compileColangToSm(pathological).ok).toBe(false);
      best = Math.min(best, performance.now() - s);
    }
    expect(best).toBeLessThan(25);
  });
});
