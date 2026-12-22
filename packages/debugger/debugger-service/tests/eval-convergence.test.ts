import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";
import { SessionQualLedger } from "../src/session-ledger.ts";
import {
  EvalRunnerBridge,
  EvalRunnerBusyError,
  EvalRunnerValidationError,
  resolveContainedEvalDir,
  resolveEvalsRepo,
  validateEvalBaseUrl,
  validateEvalQual,
} from "../src/eval-runner-bridge.ts";

// Best-effort temp-dir cleanup. On Windows, SQLite handles in %TEMP% can stay locked briefly after close();
// retry a few times, then leave the temp dir for the OS instead of failing assertions about ledger behavior.
function removeTempDir(dir: string): void {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      const lockError = code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY";
      if (lockError && attempt < 3) {
        Bun.sleepSync(50 * (attempt + 1));
        continue;
      }
      if (lockError) return;
      throw error;
    }
  }
}

const STUB_RUNNER = `#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
function value(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : null;
}
const dir = value("--dir");
const qual = value("--qual") ?? "objective-quality";
const out = value("--out");
const base = path.basename(dir ?? "");
if (base.startsWith("slow")) {
  fs.writeFileSync(path.join(dir, "started.marker"), "1");
  await Bun.sleep(1200);
}
if (base.startsWith("hang")) {
  await Bun.sleep(30000);
}
if (base.startsWith("noisy")) {
  process.stdout.write("x".repeat(50000));
  process.stderr.write("y".repeat(50000));
}
const scorecard = {
  runner: "moore-evals-runner",
  scorecardVersion: "1",
  fixtures: [],
  summary: {
    fixtures: 1,
    checks: { total: 1, pass: 1, fail: 0, skip: 0, evaluated: 1 },
    score: 97.5,
    scoreable: true,
    passed: true,
  },
  exitCode: 0,
  qual: {
    selected: qual,
    score: 88,
    passed: true,
    scores: { "objective-quality": 97.5, "time-to-delivery": 88, cost: 80 },
    metrics: {
      wallMs: 250,
      checks: { total: 1, pass: 1, fail: 0, skip: 0, evaluated: 1 },
      tokens: { input: 120, output: 30, total: 150 },
      costUsd: 0.125,
      steps: 1,
    },
    targets: {},
  },
  stub: { dir, qual, baseUrl: process.env.MOORE_DEBUG_BASE_URL ?? null },
};
if (out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(scorecard));
} else {
  process.stdout.write(JSON.stringify(scorecard));
}
`;

async function waitForFile(filePath: string, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) return true;
    await Bun.sleep(10);
  }
  return false;
}

describe("SessionQualLedger", () => {
  test("shares a Database handle without owning or closing it", () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-ledger-shared-"));
    const dbPath = join(dir, "debugger.sqlite");
    const shared = new Database(dbPath);
    try {
      const ledger = new SessionQualLedger(shared);
      expect((ledger as unknown as { ownsDb: boolean }).ownsDb).toBe(false);
      ledger.selectQual("shared-session", { activeQualId: "time-to-delivery", maxDurationMs: 5000 });
      ledger.recordUsage({
        sessionId: "shared-session",
        automatonId: "auto-1",
        tokensIn: 20,
        tokensOut: 10,
        costUsd: 0.25,
        durationMs: 750,
        qualityScore: 91,
        status: "passed",
      });
      const second = new SessionQualLedger(shared);
      const summary = second.getSessionSummary("shared-session");
      expect(summary.activeQualId).toBe("time-to-delivery");
      expect(summary.totals.entries).toBe(1);
      expect(summary.totals.tokensIn).toBe(20);
      expect(summary.totals.tokensOut).toBe(10);
      expect(summary.totals.costUsd).toBe(0.25);
      expect(summary.totals.durationMs).toBe(750);
      expect(summary.budgetRemaining.maxDurationMs).toBe(4250);
      expect(summary.ceilingBreached).toBe(false);
      expect(summary.pills.map((pill) => pill.shortLabel)).toEqual(["Quality", "Time", "Cost"]);
      expect(summary.pills.find((pill) => pill.active)?.id).toBe("time-to-delivery");
      expect(summary.entries[0]?.automatonId).toBe("auto-1");

      ledger.close();
      second.close();
      expect((shared.query("SELECT 1 AS ok").get() as { ok: number }).ok).toBe(1);
    } finally {
      shared.close(false);
      removeTempDir(dir);
    }
  });

  test("persists selection and usage across restarts and flags ceiling breaches", () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-ledger-restart-"));
    const dbPath = join(dir, "debugger.sqlite");
    try {
      const first = new SessionQualLedger(dbPath);
      expect((first as unknown as { ownsDb: boolean }).ownsDb).toBe(true);
      first.selectQual("restart-session", {
        activeQualId: "cost",
        maxCostUsd: 1,
        maxDurationMs: 1000,
        minQualityScore: 85,
      });
      first.recordUsage({
        sessionId: "restart-session",
        qualId: "cost",
        tokensIn: 100,
        tokensOut: 50,
        costUsd: 0.5,
        durationMs: 400,
        qualityScore: 92,
        status: "passed",
      });
      const before = first.getSessionSummary("restart-session");
      expect(before.budgetRemaining.maxCostUsd).toBeCloseTo(0.5, 6);
      expect(before.ceilingBreached).toBe(false);
      first.close();

      const reopened = new SessionQualLedger(dbPath);
      const persisted = reopened.getSessionSummary("restart-session");
      expect(persisted.activeQualId).toBe("cost");
      expect(persisted.activeQual.shortLabel).toBe("Cost");
      expect(persisted.targets).toEqual({
        activeQualId: "cost",
        maxCostUsd: 1,
        maxDurationMs: 1000,
        minQualityScore: 85,
      });
      expect(persisted.totals.entries).toBe(1);
      expect(persisted.totals.tokensIn).toBe(100);
      expect(persisted.budgetRemaining.maxDurationMs).toBe(600);
      expect(persisted.budgetRemaining.minQualityScore).toBe(7);

      reopened.recordUsage({
        sessionId: "restart-session",
        qualId: "cost",
        tokensIn: 10,
        tokensOut: 5,
        costUsd: 0.75,
        durationMs: 700,
        qualityScore: 80,
        status: "passed",
      });
      const breached = reopened.getSessionSummary("restart-session");
      expect(breached.ceilingBreached).toBe(true);
      expect(breached.breaches).toEqual(["maxCostUsd", "maxDurationMs", "minQualityScore"]);
      expect(breached.budgetRemaining.maxCostUsd).toBeCloseTo(-0.25, 6);
      expect(breached.entries.length).toBe(2);
      reopened.close();

      const afterClose = new SessionQualLedger(dbPath);
      expect(afterClose.getSessionSummary("restart-session").totals.entries).toBe(2);
      afterClose.close();
    } finally {
      removeTempDir(dir);
    }
  });

  test("validates targets and qual ids", () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-ledger-invalid-"));
    const ledger = new SessionQualLedger(join(dir, "debugger.sqlite"));
    try {
      expect(() => ledger.selectQual("", { activeQualId: "cost" })).toThrow();
      expect(() =>
        ledger.selectQual("s", { activeQualId: "speed" as unknown as "cost" }),
      ).toThrow();
      expect(() => ledger.selectQual("s", { activeQualId: "cost", maxCostUsd: -1 })).toThrow();
      expect(() => ledger.recordUsage({ sessionId: "s", qualId: "unknown" })).toThrow();
    } finally {
      ledger.close();
      removeTempDir(dir);
    }
  });
});

describe("EvalRunnerBridge", () => {
  let evalsRepo: string;
  let outsideDir: string;
  let previousEvalsRepo: string | undefined;

  beforeAll(() => {
    evalsRepo = mkdtempSync(join(tmpdir(), "moore-evals-repo-"));
    outsideDir = mkdtempSync(join(tmpdir(), "moore-evals-outside-"));
    mkdirSync(join(evalsRepo, "runner"), { recursive: true });
    writeFileSync(join(evalsRepo, "runner", "run-evals.mjs"), STUB_RUNNER);
    for (const name of ["fast", "slow", "hang", "noisy"]) {
      mkdirSync(join(evalsRepo, name), { recursive: true });
      writeFileSync(join(evalsRepo, name, "fixture.json"), "{}");
    }
    writeFileSync(join(outsideDir, "secret.json"), "{}");
    try {
      symlinkSync(outsideDir, join(evalsRepo, "escape"));
    } catch {}
    previousEvalsRepo = process.env.MOORE_EVALS_REPO;
    process.env.MOORE_EVALS_REPO = evalsRepo;
  });

  afterAll(() => {
    if (previousEvalsRepo === undefined) delete process.env.MOORE_EVALS_REPO;
    else process.env.MOORE_EVALS_REPO = previousEvalsRepo;
    removeTempDir(evalsRepo);
    removeTempDir(outsideDir);
  });

  test("validates evalsRepo, path containment, qual allowlist and loopback baseUrl", () => {
    expect(resolveEvalsRepo(evalsRepo)).toBe(evalsRepo);
    expect(() => resolveEvalsRepo(join(outsideDir, "missing-repo"))).toThrow(EvalRunnerValidationError);
    expect(resolveContainedEvalDir(evalsRepo, "fast")).toBe(join(evalsRepo, "fast"));
    expect(() => resolveContainedEvalDir(evalsRepo, "../outside")).toThrow(EvalRunnerValidationError);
    expect(() => resolveContainedEvalDir(evalsRepo, "fast/../../outside")).toThrow(EvalRunnerValidationError);
    expect(() => resolveContainedEvalDir(evalsRepo, outsideDir)).toThrow(EvalRunnerValidationError);
    if (existsSync(join(evalsRepo, "escape"))) {
      expect(() => resolveContainedEvalDir(evalsRepo, "escape")).toThrow(EvalRunnerValidationError);
    }
    expect(validateEvalQual("cost")).toBe("cost");
    expect(validateEvalQual("TIME-TO-DELIVERY")).toBe("time-to-delivery");
    expect(() => validateEvalQual("speed")).toThrow(EvalRunnerValidationError);
    expect(validateEvalBaseUrl("http://127.0.0.1:4129")).toBe("http://127.0.0.1:4129");
    expect(validateEvalBaseUrl("http://localhost:8080")).toBe("http://localhost:8080");
    expect(validateEvalBaseUrl("http://[::1]:9000")).toBe("http://[::1]:9000");
    for (const bad of [
      "https://127.0.0.1:4129",
      "http://evil.example:4129",
      "http://127.0.0.1:4129/api",
      "http://127.0.0.1",
      "http://[::2]:4129",
      "http://127.0.0.1:99999",
    ]) {
      expect(() => validateEvalBaseUrl(bad)).toThrow(EvalRunnerValidationError);
    }
  });

  test("runs the contained runner and returns parsed scorecard with baseUrl env", async () => {
    const bridge = new EvalRunnerBridge();
    const result = await bridge.run({
      dir: "fast",
      qual: "cost",
      baseUrl: "http://127.0.0.1:4129",
      evalsRepo,
    });
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.qual).toBe("cost");
    expect(result.dir).toBe(join(evalsRepo, "fast"));
    const scorecard = result.scorecard as any;
    expect(scorecard.qual.selected).toBe("cost");
    expect(scorecard.stub.baseUrl).toBe("http://127.0.0.1:4129");
    expect(bridge.isRunning).toBe(false);
  });

  test("enforces a single concurrent run mutex", async () => {
    const bridge = new EvalRunnerBridge();
    const marker = join(evalsRepo, "slow", "started.marker");
    rmSync(marker, { force: true });
    const first = bridge.run({ dir: "slow", qual: "cost", evalsRepo });
    expect(await waitForFile(marker)).toBe(true);
    await expect(bridge.run({ dir: "fast", qual: "cost", evalsRepo })).rejects.toBeInstanceOf(
      EvalRunnerBusyError,
    );
    const firstResult = await first;
    expect(firstResult.exitCode).toBe(0);
    const secondResult = await bridge.run({ dir: "fast", qual: "cost", evalsRepo });
    expect(secondResult.exitCode).toBe(0);
  });

  test("hard timeout kills the run and bounds stdout/stderr", async () => {
    const bridge = new EvalRunnerBridge();
    const started = Date.now();
    const timedOut = await bridge.run({ dir: "hang", qual: "cost", evalsRepo, timeoutMs: 150 });
    expect(timedOut.timedOut).toBe(true);
    expect(timedOut.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);

    const noisy = await bridge.run({ dir: "noisy", qual: "cost", evalsRepo });
    expect(noisy.exitCode).toBe(0);
    expect(noisy.stdout.length).toBeLessThanOrEqual(20000);
    expect(noisy.stderr.length).toBeLessThanOrEqual(20000);
    expect(noisy.stdoutTruncated).toBe(true);
    expect(noisy.stderrTruncated).toBe(true);
  });
});

describe("eval convergence HTTP endpoints", () => {
  let evalsRepo: string;
  let tempDir: string;
  let running: RunningDebuggerServer;
  let previousEvalsRepo: string | undefined;
  const authHeaders = (): Record<string, string> =>
    (running as unknown as { authHeaders?: Record<string, string> }).authHeaders ?? {};

  beforeAll(() => {
    evalsRepo = mkdtempSync(join(tmpdir(), "moore-evals-http-"));
    mkdirSync(join(evalsRepo, "runner"), { recursive: true });
    writeFileSync(join(evalsRepo, "runner", "run-evals.mjs"), STUB_RUNNER);
    for (const name of ["fast", "slow"]) {
      mkdirSync(join(evalsRepo, name), { recursive: true });
      writeFileSync(join(evalsRepo, name, "fixture.json"), "{}");
    }
    previousEvalsRepo = process.env.MOORE_EVALS_REPO;
    process.env.MOORE_EVALS_REPO = evalsRepo;
    tempDir = mkdtempSync(join(tmpdir(), "moore-eval-http-db-"));
    running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(import.meta.dir, "..", "..", "..", ".."),
      dbPath: join(tempDir, "debugger.sqlite"),
    });
  });

  afterAll(() => {
    running.stop();
    if (previousEvalsRepo === undefined) delete process.env.MOORE_EVALS_REPO;
    else process.env.MOORE_EVALS_REPO = previousEvalsRepo;
    removeTempDir(evalsRepo);
    removeTempDir(tempDir);
  });

  test("all four endpoints reject non-loopback Origin with 403", async () => {
    const evil = { origin: "https://evil.example" };
    const responses = await Promise.all([
      fetch(`${running.url}/api/quals/select`, {
        method: "POST",
        headers: { ...evil, "content-type": "application/json" },
        body: JSON.stringify({ sessionId: "evil", activeQualId: "cost" }),
      }),
      fetch(`${running.url}/api/sessions/evil/ledger`, { headers: evil }),
      fetch(`${running.url}/api/evals/run`, {
        method: "POST",
        headers: { ...evil, "content-type": "application/json" },
        body: JSON.stringify({ sessionId: "evil", dir: "fast", qual: "cost" }),
      }),
      fetch(`${running.url}/api/panels/docked?sessionId=evil`, { headers: evil }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(403);
      const body = (await response.json()) as { ok: boolean };
      expect(body.ok).toBe(false);
    }
  });

  test("POST /api/evals/run rejects traversal, unknown qual and non-loopback baseUrl with 400", async () => {
    removeSlowMarker();
    const post = (payload: Record<string, unknown>) =>
      fetch(`${running.url}/api/evals/run`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: running.url, ...authHeaders() },
        body: JSON.stringify(payload),
      });
    const responses = await Promise.all([
      post({ sessionId: "s-bad", dir: "../outside", qual: "cost" }),
      post({ sessionId: "s-bad", dir: join(tempDir, "elsewhere"), qual: "cost" }),
      post({ sessionId: "s-bad", dir: "fast", qual: "speed" }),
      post({ sessionId: "s-bad", dir: "fast", qual: "cost", baseUrl: "https://evil.example:4129" }),
      post({ sessionId: "s-bad", dir: "fast", qual: "cost", baseUrl: "http://evil.example:4129" }),
      post({ sessionId: "s-bad", dir: "fast", qual: "cost", baseUrl: "http://127.0.0.1:4129/path" }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(400);
      const body = (await response.json()) as { ok: boolean };
      expect(body.ok).toBe(false);
    }
  });

  test("POST /api/quals/select persists targets, emits SSE state-sync and increments causalCutSeq", async () => {
    const controller = new AbortController();
    const reader = await openSseReader(running.url, controller);
    try {
      const hello = await readSseUntil(reader, "event: hello", 2000);
      expect(hello).toContain("event: hello");

      const before = await fetch(`${running.url}/api/automaton/list`).then(
        (res) => res.json() as Promise<{ causalCutSeq: number }>,
      );
      const response = await fetch(`${running.url}/api/quals/select`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: running.url, ...authHeaders() },
        body: JSON.stringify({
          sessionId: "s-eval",
          activeQualId: "cost",
          maxCostUsd: 0.5,
          maxDurationMs: 5000,
        }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as any;
      expect(body.ok).toBe(true);
      expect(body.selection.activeQualId).toBe("cost");
      expect(body.targets).toEqual({ activeQualId: "cost", maxCostUsd: 0.5, maxDurationMs: 5000 });
      expect(typeof body.causalCutSeq).toBe("number");
      expect(body.causalCutSeq).toBeGreaterThan(before.causalCutSeq);
      expect(response.headers.get("x-causal-cut-seq")).toBe(String(body.causalCutSeq));

      const sync = await readSseUntil(reader, "event: state-sync", 2000);
      expect(sync).toContain("event: state-sync");
      expect(sync).toContain('"verb":"qual.select"');
      expect(sync).toContain('"sessionId":"s-eval"');
    } finally {
      controller.abort();
      try {
        await reader.cancel();
      } catch {}
    }
  });

  test("POST /api/evals/run ingests a real contained run and ledger/docked endpoints project it", async () => {
    const runRes = await fetch(`${running.url}/api/evals/run`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: running.url, ...authHeaders() },
      body: JSON.stringify({
        sessionId: "s-eval",
        dir: "fast",
        qual: "cost",
        automatonId: "eval-auto",
      }),
    });
    expect(runRes.status).toBe(200);
    const runBody = (await runRes.json()) as any;
    expect(runBody.ok).toBe(true);
    expect(runBody.passed).toBe(true);
    expect(runBody.exitCode).toBe(0);
    expect(runBody.scorecard.qual.selected).toBe("cost");
    expect(runBody.ledgerEntry.qualId).toBe("cost");
    expect(runBody.ledgerEntry.tokensIn).toBe(120);
    expect(runBody.ledgerEntry.tokensOut).toBe(30);
    expect(runBody.ledgerEntry.costUsd).toBe(0.125);
    expect(runBody.ledgerEntry.durationMs).toBe(250);
    expect(runBody.ledgerEntry.qualityScore).toBe(80);
    expect(runBody.ledgerEntry.status).toBe("passed");
    expect(typeof runBody.causalCutSeq).toBe("number");

    const ledgerRes = await fetch(`${running.url}/api/sessions/s-eval/ledger`, {
      headers: { origin: running.url },
    });
    expect(ledgerRes.status).toBe(200);
    const ledger = (await ledgerRes.json()) as any;
    expect(ledger.ok).toBe(true);
    expect(ledger.sessionId).toBe("s-eval");
    expect(ledger.activeQualId).toBe("cost");
    expect(ledger.activeQual.shortLabel).toBe("Cost");
    expect(ledger.totals.entries).toBe(1);
    expect(ledger.totals.tokensIn).toBe(120);
    expect(ledger.totals.costUsd).toBe(0.125);
    expect(ledger.budgetRemaining.maxCostUsd).toBeCloseTo(0.375, 6);
    expect(ledger.ceilingBreached).toBe(false);
    expect(ledger.entries.length).toBe(1);
    expect(ledger.entries[0].automatonId).toBe("eval-auto");
    expect(ledger.entries[0].status).toBe("passed");
    expect(ledger.pills.map((pill: any) => pill.shortLabel)).toEqual(["Quality", "Time", "Cost"]);
    expect(ledger.summary.sessionId).toBe("s-eval");

    const panelsRes = await fetch(`${running.url}/api/panels/docked?sessionId=s-eval`, {
      headers: { origin: running.url },
    });
    expect(panelsRes.status).toBe(200);
    const panels = (await panelsRes.json()) as any;
    expect(panels.ok).toBe(true);
    expect(panels.sessionId).toBe("s-eval");
    expect(panels.panels.panel1.thread.sessionId).toBe("s-eval");
    expect(panels.panels.panel1.controls.icons.length).toBeGreaterThan(0);
    expect(panels.panels.panel1.queue.pausedCount).toBe(0);
    expect(panels.panels.panel1.qualBudget.activeQual.id).toBe("cost");
    expect(panels.panels.panel1.qualBudget.pills.length).toBe(3);
    expect(panels.panels.panel2.transitionLedger.entries.length).toBe(1);
    expect(panels.panels.panel2.transitionLedger.totals.costUsd).toBe(0.125);
    expect(panels.panel1.qualBudget.budgetRemaining.maxCostUsd).toBeCloseTo(0.375, 6);

    const missingSession = await fetch(`${running.url}/api/panels/docked`);
    expect(missingSession.status).toBe(400);

    const breachSelect = await fetch(`${running.url}/api/quals/select`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: running.url, ...authHeaders() },
      body: JSON.stringify({
        sessionId: "s-eval",
        activeQualId: "cost",
        maxCostUsd: 0.5,
        minQualityScore: 90,
      }),
    });
    expect(breachSelect.status).toBe(200);
    const breachedLedger = await fetch(`${running.url}/api/sessions/s-eval/ledger`, {
      headers: { origin: running.url },
    }).then((res) => res.json() as Promise<any>);
    expect(breachedLedger.ceilingBreached).toBe(true);
    expect(breachedLedger.breaches).toContain("minQualityScore");
    expect(breachedLedger.budgetRemaining.minQualityScore).toBe(-10);
  });

  test("POST /api/evals/run returns 409 while another run is in progress", async () => {
    removeSlowMarker();
    const marker = join(evalsRepo, "slow", "started.marker");
    const slowRun = fetch(`${running.url}/api/evals/run`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: running.url, ...authHeaders() },
      body: JSON.stringify({ sessionId: "s-concurrent", dir: "slow", qual: "cost" }),
    });
    expect(await waitForFile(marker)).toBe(true);
    const concurrent = await fetch(`${running.url}/api/evals/run`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: running.url, ...authHeaders() },
      body: JSON.stringify({ sessionId: "s-concurrent", dir: "fast", qual: "cost" }),
    });
    expect(concurrent.status).toBe(409);
    const concurrentBody = (await concurrent.json()) as any;
    expect(concurrentBody.code).toBe("EVAL_RUN_BUSY");
    const slowResponse = await slowRun;
    expect(slowResponse.status).toBe(200);
    const after = await fetch(`${running.url}/api/evals/run`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: running.url, ...authHeaders() },
      body: JSON.stringify({ sessionId: "s-concurrent", dir: "fast", qual: "cost" }),
    });
    expect(after.status).toBe(200);
  });

  test("selection and ledger persist across a server restart", async () => {
    const dbPath = join(tempDir, "debugger.sqlite");
    running.stop();
    running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(import.meta.dir, "..", "..", "..", ".."),
      dbPath,
    });
    const ledger = await fetch(`${running.url}/api/sessions/s-eval/ledger`).then(
      (res) => res.json() as Promise<any>,
    );
    expect(ledger.activeQualId).toBe("cost");
    expect(ledger.totals.entries).toBe(1);
    expect(ledger.entries[0].tokensIn).toBe(120);
    const panels = await fetch(`${running.url}/api/panels/docked?sessionId=s-eval`).then(
      (res) => res.json() as Promise<any>,
    );
    expect(panels.panel1.qualBudget.activeQual.id).toBe("cost");
    expect(panels.panel2.transitionLedger.entries.length).toBe(1);
  });

  function removeSlowMarker() {
    rmSync(join(evalsRepo, "slow", "started.marker"), { force: true });
  }
});

async function openSseReader(baseUrl: string, controller: AbortController) {
  let watchUrl = `${baseUrl}/api/ui/watch`;
  try {
    const origin = new URL(baseUrl).origin;
    const ticketRes = await fetch(`${baseUrl}/api/ui/watch/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: "{}",
    });
    if (ticketRes.ok) {
      const data = (await ticketRes.json()) as { ticket?: string };
      if (data.ticket) watchUrl = `${baseUrl}/api/ui/watch?ticket=${encodeURIComponent(data.ticket)}`;
    }
  } catch {}
  const response = await fetch(watchUrl, { signal: controller.signal });
  expect(response.status).toBe(200);
  return response.body!.getReader();
}

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  needle: string,
  timeoutMs: number,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (!text.includes(needle)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const read = await Promise.race([
      reader.read(),
      Bun.sleep(remaining).then(() => ({ value: undefined, done: true })),
    ]);
    if (read.done) break;
    text += decoder.decode(read.value, { stream: true });
  }
  return text;
}
