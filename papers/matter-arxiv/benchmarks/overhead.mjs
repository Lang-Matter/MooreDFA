import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutomatonDebuggerStore } from "../../../packages/debugger/debugger-service/src/nl-automaton-compiler.ts";
import { AutomatonTimeMachine } from "../../../packages/debugger/debugger-service/src/automaton-time-machine.ts";
import { InteractiveStepQueue } from "../../../packages/debugger/debugger-service/src/step-queue.ts";
import { ClaudeStepDebugger } from "../../../packages/debugger/debugger-service/src/claude-step-debugger.ts";
import { dispatchSymmetricCommand } from "../../../packages/debugger/debugger-service/src/reverse-driver.ts";
import { startDebuggerServer } from "../../../packages/debugger/debugger-service/server.ts";
import { collectEnvironment, finish, summarizeMs, REPO_ROOT } from "./lib.mjs";

const WARMUP_ITERATIONS = 12;
const REPETITIONS = 40;

function buildDefinition() {
  return {
    name: "Structured Moore Machine",
    machineKind: "moore",
    initialState: "Q1",
    states: [
      { id: "Q1", label: "Q1", kind: "initial", output: "0", description: "Automaton state Q1", breakpointTools: [] },
      { id: "Q2", label: "Q2", kind: "normal", output: "0", description: "Automaton state Q2", breakpointTools: [] },
      { id: "Q3", label: "Q3", kind: "accept", output: "1", description: "Automaton state Q3", breakpointTools: [] },
    ],
    transitions: [
      { from: "Q1", to: "Q2", event: "start", breakpoint: false },
      { from: "Q2", to: "Q1", event: "next", breakpoint: false },
      { from: "Q2", to: "Q3", event: "complete", breakpoint: false },
    ],
  };
}

function roundMs(value) {
  return Math.round(value * 1e4) / 1e4;
}

async function measureVariant(name, op, description) {
  for (let i = 0; i < WARMUP_ITERATIONS; i += 1) await op(i);
  const samplesMs = [];
  for (let i = 0; i < REPETITIONS; i += 1) {
    const t0 = performance.now();
    await op(WARMUP_ITERATIONS + i);
    samplesMs.push(performance.now() - t0);
  }
  const statsMs = summarizeMs(samplesMs);
  return {
    name,
    description,
    warmupIterations: WARMUP_ITERATIONS,
    repetitions: REPETITIONS,
    statsMs,
    statsUs: {
      medianUs: roundMs(statsMs.medianMs * 1000),
      p95Us: roundMs(statsMs.p95Ms * 1000),
    },
    samplesMs,
  };
}

export async function run() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "matter-bench-overhead-"));
  const inProcDbPath = path.join(tempDir, "inproc.sqlite");
  const httpDbPath = path.join(tempDir, "http.sqlite");
  let runningServer = null;
  let inProcDb = null;
  try {
    // In-process paths share one SQLite connection, matching the debugger server pattern.
    inProcDb = new Database(inProcDbPath);
    inProcDb.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    const store = new AutomatonDebuggerStore(inProcDb);
    const timeMachine = new AutomatonTimeMachine(inProcDb);
    const stepQueue = new InteractiveStepQueue(inProcDb);
    const stepDebugger = new ClaudeStepDebugger(inProcDb);
    const ctx = {
      store,
      timeMachine,
      stepQueue,
      stepDebugger,
      livestreamHub: { broadcast() {} },
      workspaceRoot: REPO_ROOT,
    };
    const automaton = store.compileStructuredAndSave(buildDefinition());
    const automatonId = automaton.automatonId;
    const definition = buildDefinition();

    const assertInProcAtQ1 = () => {
      const current = store.getAutomaton(automatonId)?.currentState;
      if (current !== "Q1") throw new Error(`Expected in-process automaton at Q1, found ${current}`);
    };
    let inProcPhase = 0;
    const nextInProcEvent = () => (inProcPhase++ % 2 === 0 ? "start" : "next");
    const runInProcGate = async () => {
      const pausedPromise = dispatchSymmetricCommand(ctx, {
        verb: "step.pauseAndWait",
        origin: "hook",
        args: {
          automatonId,
          toolName: "Bash",
          toolInput: { command: "echo ok" },
          timeoutMs: 5000,
        },
      });
      const resolvedPromise = dispatchSymmetricCommand(ctx, {
        verb: "step.resolve",
        origin: "ui",
        args: { resolution: "approve" },
      });
      const [paused, resolved] = await Promise.all([pausedPromise, resolvedPromise]);
      if (!paused.ok || paused.timedOut || paused.break?.status !== "approved") {
        throw new Error(`In-process gate pause failed: ${JSON.stringify(paused)}`);
      }
      if (!resolved.ok || resolved.break?.status !== "approved") {
        throw new Error(`In-process gate resolve failed: ${JSON.stringify(resolved)}`);
      }
    };

    const variants = [];

    assertInProcAtQ1();
    inProcPhase = 0;
    variants.push(
      await measureVariant(
        "inproc_unguarded_store_step",
        () => {
          const event = nextInProcEvent();
          store.step(automatonId, { event });
        },
        "Direct AutomatonDebuggerStore.step() in-process: SQLite transition + frame insert, no gate, no reverse-driver envelope, no HTTP.",
      ),
    );

    assertInProcAtQ1();
    inProcPhase = 0;
    variants.push(
      await measureVariant(
        "inproc_reverse_driver_step",
        async () => {
          const event = nextInProcEvent();
          const out = await dispatchSymmetricCommand(ctx, {
            verb: "step",
            origin: "hook",
            args: { automatonId, event },
          });
          if (!out.ok) throw new Error("Reverse-driver step failed");
        },
        "dispatchSymmetricCommand({verb:'step'}) in-process: reverse-driver envelope, causal-cut sequencing, broadcast event, and store.step (no HTTP).",
      ),
    );

    assertInProcAtQ1();
    variants.push(
      await measureVariant(
        "inproc_gate_pause_resolve_pair",
        async () => {
          await runInProcGate();
        },
        "In-process pre-tool pause-resolve gate pair: step.pauseAndWait (hook enqueue + waiter) resolved by step.resolve (ui approve), through reverse-driver with a no-op livestream hub.",
      ),
    );

    assertInProcAtQ1();
    inProcPhase = 0;
    variants.push(
      await measureVariant(
        "inproc_guarded_step_with_gate",
        async () => {
          await runInProcGate();
          const event = nextInProcEvent();
          store.step(automatonId, { event });
        },
        "In-process guarded step: pause-resolve gate pair followed by one AutomatonDebuggerStore.step().",
      ),
    );

    // Loopback HTTP path on an ephemeral loopback-only debugger server.
    runningServer = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: REPO_ROOT,
      dbPath: httpDbPath,
    });
    const headers = {
      "content-type": "application/json",
      origin: "http://127.0.0.1:4132",
      ...runningServer.authHeaders,
    };
    const postJson = async (route, body) => {
      const response = await fetch(`${runningServer.url}${route}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${route}: ${JSON.stringify(payload)}`);
      }
      return payload;
    };
    const compiled = await postJson("/api/automaton/compile-definition", definition);
    if (!compiled.ok || !compiled.automaton?.automatonId) {
      throw new Error(`HTTP compile-definition failed: ${JSON.stringify(compiled)}`);
    }
    const httpAutomatonId = compiled.automaton.automatonId;
    let httpPhase = 0;
    const nextHttpEvent = () => (httpPhase++ % 2 === 0 ? "start" : "next");

    variants.push(
      await measureVariant(
        "loopback_http_dispatch_step",
        async () => {
          const event = nextHttpEvent();
          const out = await postJson("/api/reverse/dispatch", {
            verb: "step",
            origin: "hook",
            args: { automatonId: httpAutomatonId, event },
          });
          if (!out.ok) throw new Error("HTTP dispatch step failed");
        },
        "POST /api/reverse/dispatch {verb:'step'} over 127.0.0.1 ephemeral Bun.serve server with Bearer auth and loopback Origin header.",
      ),
    );

    variants.push(
      await measureVariant(
        "loopback_http_gate_pause_resolve_pair",
        async () => {
          const paused = await postJson("/api/reverse/dispatch", {
            verb: "step.pause",
            origin: "hook",
            args: {
              automatonId: httpAutomatonId,
              toolName: "Bash",
              toolInput: { command: "echo ok" },
            },
          });
          const breakId = paused.break?.breakId;
          if (!paused.ok || !breakId) throw new Error(`HTTP pause failed: ${JSON.stringify(paused)}`);
          const resolved = await postJson("/api/reverse/dispatch", {
            verb: "step.resolve",
            origin: "ui",
            args: { breakId, resolution: "approve" },
          });
          if (!resolved.ok || resolved.break?.status !== "approved") {
            throw new Error(`HTTP resolve failed: ${JSON.stringify(resolved)}`);
          }
        },
        "Two HTTP loopback POST /api/reverse/dispatch calls: step.pause (hook) then step.resolve (ui approve) with Bearer auth.",
      ),
    );

    // Sanity check that the stepped automaton alternates correctly after even warmup+repetition counts.
    if (inProcPhase % 2 !== 0 || httpPhase % 2 !== 0) {
      throw new Error("Unexpected odd step phase after even warmup/repetition count");
    }

    const byName = Object.fromEntries(variants.map((variant) => [variant.name, variant]));
    const delta = (fromName, toName) => {
      const from = byName[fromName].statsMs;
      const to = byName[toName].statsMs;
      return {
        from: fromName,
        to: toName,
        medianDeltaMs: roundMs(to.medianMs - from.medianMs),
        medianDeltaUs: roundMs((to.medianMs - from.medianMs) * 1000),
        p95DeltaMs: roundMs(to.p95Ms - from.p95Ms),
        p95DeltaUs: roundMs((to.p95Ms - from.p95Ms) * 1000),
      };
    };
    const deltas = [
      delta("inproc_unguarded_store_step", "inproc_reverse_driver_step"),
      delta("inproc_unguarded_store_step", "inproc_gate_pause_resolve_pair"),
      delta("inproc_unguarded_store_step", "inproc_guarded_step_with_gate"),
      delta("inproc_reverse_driver_step", "loopback_http_dispatch_step"),
      delta("inproc_gate_pause_resolve_pair", "loopback_http_gate_pause_resolve_pair"),
      delta("inproc_unguarded_store_step", "loopback_http_dispatch_step"),
    ];

    const result = {
      id: "M-OVERHEAD",
      title: "Local in-process and loopback HTTP gate/reverse-driver overhead",
      status: "measured",
      scope: "local-loopback-microbenchmark",
      ok: variants.length === 6,
      environment: collectEnvironment(),
      protocol: {
        implementation:
          "In-process variants use real AutomatonDebuggerStore, AutomatonTimeMachine, InteractiveStepQueue, ClaudeStepDebugger, and dispatchSymmetricCommand on a shared temp SQLite DB with a no-op livestream hub. Loopback variant starts startDebuggerServer on 127.0.0.1 port 0 with a separate temp SQLite DB and POSTs Bearer-authenticated /api/reverse/dispatch requests.",
        machine: "3-state Structured Moore Machine Q1(initial) --start--> Q2 --next--> Q1; Q2 --complete--> Q3(accept).",
        warmupIterations: WARMUP_ITERATIONS,
        repetitions: REPETITIONS,
        timingSource: "performance.now() around the complete awaited operation per sample, including SQLite writes, JSON encode/decode, and (for HTTP) fetch round-trip.",
        statistics: "median and p95 (R type 7) over per-call samples; deltas are differences of medians/p95s.",
      },
      variants,
      deltas,
      summary: {
        unguardedBaselineVariant: "inproc_unguarded_store_step",
        unguardedBaselineMedianMs: byName.inproc_unguarded_store_step.statsMs.medianMs,
        inprocGuardedStepMedianMs: byName.inproc_guarded_step_with_gate.statsMs.medianMs,
        loopbackHttpDispatchStepMedianMs: byName.loopback_http_dispatch_step.statsMs.medianMs,
        loopbackHttpGatePairMedianMs: byName.loopback_http_gate_pause_resolve_pair.statsMs.medianMs,
      },
      limitations: [
        "This is a local loopback microbenchmark, not a live harness benchmark.",
        "The unguarded baseline is direct in-process AutomatonDebuggerStore.step(), not a live Claude Code, Codex, OpenCode, Antigravity, or Turing tool execution.",
        "The in-process reverse-driver variants use a no-op livestream hub; the loopback HTTP variants use real Bun.serve with Bearer auth and an idle livestream hub on 127.0.0.1.",
        "No cost (USD) or time-to-delivery (ms) qual deltas are claimed; those require controlled end-to-end live harness runs that are not available in this authoring environment.",
        "Human pause/approval think time is excluded by resolving the gate programmatically.",
      ],
    };
    return result;
  } finally {
    try {
      if (runningServer) runningServer.stop();
    } finally {
      try {
        if (inProcDb) inProcDb.close(false);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }
}

if (import.meta.main) {
  await finish(await run());
}
