import { compileColangToSm, sha256Hex, MAX_COLANG_BYTES } from "../../../packages/colang/src/index.ts";
import { collectEnvironment, finish, summarizeMs } from "./lib.mjs";

const STATE_COUNTS = [4, 16, 64, 256];
const TRANSITIONS_PER_STATE = [1, 2, 4, 8];
const MAX_TRANSITIONS = 2048;
const WARMUP_ITERATIONS = 5;
const REPETITIONS = 30;

export function generateColangBenchmarkSource(states, transitionsPerState) {
  const events = Array.from({ length: transitionsPerState }, (_, index) => `e${index}`);
  let source = `machine bench_${states}_${transitionsPerState} kind moore:\n`;
  source += `  alphabet [${events.join(", ")}]\n`;
  source += "  outputs [idle, done]\n";
  for (let state = 0; state < states; state += 1) {
    const isInitial = state === 0;
    const isAccept = state === states - 1;
    source += `  flow S${state}:\n`;
    source += `    output ${isAccept ? "done" : "idle"}\n`;
    source += `    kind ${isInitial ? "initial" : isAccept ? "accept" : "normal"}\n`;
    for (let edge = 0; edge < transitionsPerState; edge += 1) {
      const target = (state + edge + 1) % states;
      source += `    match ${events[edge]} -> S${target}\n`;
    }
  }
  return source;
}

export async function run() {
  // Warm the compiler/runtime once on a representative large program before recording points.
  const globalWarmupSource = generateColangBenchmarkSource(256, 8);
  for (let i = 0; i < 10; i += 1) compileColangToSm(globalWarmupSource);

  const points = [];
  let allCompiledOk = true;
  let allIdentityChecksPassed = true;
  let maxSourceBytes = 0;
  let maxTransitionsObserved = 0;

  for (const states of STATE_COUNTS) {
    for (const transitionsPerState of TRANSITIONS_PER_STATE) {
      const transitions = states * transitionsPerState;
      if (transitions > MAX_TRANSITIONS) continue;
      const source = generateColangBenchmarkSource(states, transitionsPerState);
      const sourceBytes = Buffer.byteLength(source, "utf8");
      if (sourceBytes > MAX_COLANG_BYTES) {
        throw new Error(`Generated source exceeds MAX_COLANG_BYTES: ${sourceBytes}`);
      }
      maxSourceBytes = Math.max(maxSourceBytes, sourceBytes);
      maxTransitionsObserved = Math.max(maxTransitionsObserved, transitions);

      for (let i = 0; i < WARMUP_ITERATIONS; i += 1) {
        const warmup = compileColangToSm(source);
        if (!warmup.ok) {
          throw new Error(`Warmup compile failed for ${states} states / ${transitions} transitions: ${JSON.stringify(warmup.errors)}`);
        }
      }

      const samplesMs = [];
      let lastResult = null;
      let firstIdentity = null;
      let lastIdentity = null;
      let lastCanonicalSmBytes = 0;
      let lastDiagnostics = null;
      for (let i = 0; i < REPETITIONS; i += 1) {
        const t0 = performance.now();
        const result = compileColangToSm(source);
        const elapsed = performance.now() - t0;
        if (!result.ok) {
          allCompiledOk = false;
          throw new Error(`Compile failed at ${states} states / ${transitions} transitions: ${JSON.stringify(result.errors)}`);
        }
        samplesMs.push(elapsed);
        lastResult = result;
        if (firstIdentity === null) firstIdentity = result.identity;
        lastIdentity = result.identity;
        lastCanonicalSmBytes = Buffer.byteLength(result.canonicalSm, "utf8");
        lastDiagnostics = result.diagnostics;
      }

      const identityMatchesSha = lastResult !== null && lastIdentity === sha256Hex(lastResult.canonicalSm);
      const identityStable = firstIdentity === lastIdentity;
      const docStates = lastResult.document.states.length;
      const docTransitions = lastResult.document.transitions.length;
      if (identityMatchesSha !== true || identityStable !== true) allIdentityChecksPassed = false;
      if (docStates !== states || docTransitions !== transitions) {
        throw new Error(`Emitted document counts mismatch for ${states}/${transitions}: states=${docStates} transitions=${docTransitions}`);
      }

      points.push({
        states,
        transitions,
        transitionsPerState,
        sourceBytes,
        canonicalSmBytes: lastCanonicalSmBytes,
        identity: lastIdentity,
        identityMatchesSha256: identityMatchesSha,
        identityStable,
        diagnostics: {
          deadlockFree: lastDiagnostics?.deadlockFree ?? null,
          allReachable: lastDiagnostics?.allReachable ?? null,
        },
        statsMs: summarizeMs(samplesMs),
        samplesMs,
      });
    }
  }

  const medians = points.map((point) => point.statsMs.medianMs);
  const p95s = points.map((point) => point.statsMs.p95Ms);
  const maxPoint = points.find((point) => point.states === 256 && point.transitions === 2048) ?? null;
  const result = {
    id: "M-COLANG-PERF",
    title: "Moore Colang .co -> .sm v0 compile plus SHA-256 identity scaling",
    status: "measured",
    ok: allCompiledOk && allIdentityChecksPassed && points.length === 16,
    environment: collectEnvironment(),
    protocol: {
      implementation: "packages/colang/src/index.ts compileColangToSm (lexer + parser + verify + emitSmDocument canonical JSON + pure-TS sha256Hex)",
      generatedPrograms: "Valid deterministic Moore machines with 4/16/64/256 states and 1/2/4/8 transitions per state (capped at 2048 total transitions); alphabet events e0..e7; S0 initial via e0 ring; final state accept; all states reachable and deadlock-free.",
      warmupIterations: WARMUP_ITERATIONS,
      repetitions: REPETITIONS,
      timingSource: "performance.now() around each compileColangToSm call; includes parsing, verification, canonical serialization, and SHA-256 identity computation.",
      statistics: "median and nearest-rank/linear-interpolated p95 (R type 7) over per-call samples",
    },
    points,
    summary: {
      pointCount: points.length,
      stateCounts: STATE_COUNTS,
      transitionsPerState: TRANSITIONS_PER_STATE,
      maxStatesTested: Math.max(...points.map((point) => point.states)),
      maxTransitionsTested: maxTransitionsObserved,
      maxSourceBytes,
      allCompiledOk,
      allIdentityChecksPassed,
      minMedianMs: Math.min(...medians),
      maxMedianMs: Math.max(...medians),
      maxP95Ms: Math.max(...p95s),
      maxPoint: maxPoint
        ? {
            states: maxPoint.states,
            transitions: maxPoint.transitions,
            sourceBytes: maxPoint.sourceBytes,
            medianMs: maxPoint.statsMs.medianMs,
            p95Ms: maxPoint.statsMs.p95Ms,
            identity: maxPoint.identity,
          }
        : null,
    },
  };
  return result;
}

if (import.meta.main) {
  await finish(await run());
}
