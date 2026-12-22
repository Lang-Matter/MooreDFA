import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  clearHarnessProbeCache,
  probeAllHarnesses,
} from "../src/harness-prober.ts";
import {
  startDebuggerServer,
  type DebuggerProbeReport,
  type RunningDebuggerServer,
} from "../server.ts";

const WORKSPACE_ROOT = resolve(import.meta.dir, "../..");
const DEBUGGER_ROOT = resolve(import.meta.dir, "..");
const WIRE_CONTRACT_PATH = join(WORKSPACE_ROOT, "federation", "wire-contract.schema.json");

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "data") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|js|mjs|cjs)$/i.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("service:debugger — Multi-Harness Prober (Live Machine)", () => {
  test("detects claude, codex, oma, and omc with real parsed primitives and 30s caching", async () => {
    clearHarnessProbeCache();

    const live = await probeAllHarnesses(WORKSPACE_ROOT, true);
    expect(live.cached).toBe(false);
    expect(live.durationMs).toBeLessThan(10_000);
    expect(live.harnessesDetected).toContain("claude");
    expect(live.harnessesDetected).toContain("codex");
    expect(live.harnessesDetected).toContain("oma");
    expect(live.harnessesDetected).toContain("omc");

    // Claude Code granular checks
    const claude = live.harnesses.claude;
    expect(claude.detected).toBe(true);
    expect(claude.version).toBeTruthy();
    expect(claude.details.streamJsonCapabilities.outputFormatStreamJson).toBe(true);
    expect(claude.details.streamJsonCapabilities.inputFormatStreamJson).toBe(true);
    expect(claude.details.streamJsonCapabilities.includePartialMessages).toBe(true);
    expect(claude.details.workspacePlugins.totalPlugins).toBeGreaterThan(0);

    // Codex CLI granular checks
    const codex = live.harnesses.codex;
    expect(codex.detected).toBe(true);
    expect(codex.version).toContain("codex");
    expect(codex.details.appServerStartupConfig.available).toBe(true);
    expect(codex.details.appServerStartupConfig.appServerVersion).toBeTruthy();
    expect(codex.details.features.total).toBeGreaterThan(20);
    expect(codex.details.features.highlighted.browser_use_full_cdp_access).toBeTruthy();
    expect(codex.details.features.highlighted.browser_annotation_api).toBeTruthy();
    expect(codex.details.features.highlighted.agent_message_board_mcp).toBeTruthy();
    expect(codex.details.features.highlighted.code_mode).toBeTruthy();
    expect(codex.details.debugSubcommands.length).toBeGreaterThanOrEqual(4);

    // OMA granular checks
    const oma = live.harnesses.oma;
    expect(oma.detected).toBe(true);
    expect(oma.version).toBeTruthy();
    if (oma.details.describe.available) {
      expect(oma.details.describe.topLevelCommands).toContain("describe");
      expect(oma.details.describe.topLevelCommands).toContain("doctor");
      expect(oma.details.describe.topLevelCommands).toContain("verify");
      expect(oma.details.describe.topLevelCommands.length).toBeGreaterThan(10);
    } else {
      expect(oma.details.installedPlugin.exists || oma.details.workspaceState.configExists || oma.details.workspaceState.memoriesDirExists).toBe(true);
    }

    // OMC granular checks
    const omc = live.harnesses.omc;
    expect(omc.detected).toBe(true);
    expect(omc.version).toBeTruthy();
    expect(omc.details.sourceModules["src/interop/shared-state.ts"]?.exists).toBe(true);
    expect(omc.details.sourceModules["src/interop/omx-team-state.ts"]?.exists).toBe(true);
    expect(omc.details.sourceModules["src/ralphthon"]?.exists).toBe(true);
    expect(omc.details.sourceModules["src/factory"]?.exists).toBe(true);
    expect(omc.details.sourceModules["src/team/runtime-v2.ts"]?.exists).toBe(true);
    expect(omc.details.sourceModules["src/hooks"]?.exists).toBe(true);
    expect(omc.details.sourceModules["src/hud"]?.exists).toBe(true);

    // OMX interop readiness
    const omx = live.harnesses.omx;
    expect(omx.details.interopReadiness.omcOmxTeamStateBridgePresent).toBe(true);
    expect(omx.details.expectedLayout.length).toBe(5);

    // OpenCode structured metadata without throwing
    const opencode = live.harnesses.opencode;
    expect(opencode.details.architectureHooks.sseEventBus).toContain("GET /event");
    expect(opencode.details.architectureHooks.sdkPackage).toBe("@opencode-ai/sdk");

    // Warm cache check (< 50ms)
    const t0 = performance.now();
    const cached = await probeAllHarnesses(WORKSPACE_ROOT, false);
    const warmElapsed = performance.now() - t0;
    expect(cached.cached).toBe(true);
    expect(warmElapsed).toBeLessThan(50);
  }, 15_000);
});

describe("service:debugger — Standalone HTTP Microservice & Wire Contract", () => {
  let running: RunningDebuggerServer;
  let tempDir: string;
  let tempDbPath: string;

  beforeAll(() => {
    tempDir = join(tmpdir(), `debugger-svc-test-${Date.now().toString(36)}`);
    mkdirSync(tempDir, { recursive: true });
    tempDbPath = join(tempDir, "debugger-test.sqlite");
    running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: WORKSPACE_ROOT,
      dbPath: tempDbPath,
    });
  });

  afterAll(() => {
    running.stop();
    if (existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("serves health, CORS preflight, favicon SVG, cockpit HTML, and federation manifest", async () => {
    const healthRes = await fetch(`${running.url}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("access-control-allow-origin")).toBeNull();
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health.ok).toBe(true);
    expect(health.service).toBe("service:debugger");
    expect(health.port).toBe(running.port);
    expect(typeof health.uptimeMs).toBe("number");
    expect(health.dbHealthy).toBe(true);
    expect(health.sqlitePath).toBeUndefined();

    const preflight = await fetch(`${running.url}/api/health`, { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");

    const favRes = await fetch(`${running.url}/favicon.ico`);
    expect(favRes.status).toBe(200);
    expect(favRes.headers.get("content-type")).toContain("image/svg+xml");

    const uiRes = await fetch(`${running.url}/`);
    expect(uiRes.status).toBe(200);
    const html = await uiRes.text();
    expect(html).toContain("Agentic Harness Debugger");
    expect(html).not.toContain("Debugger Cockpit");
    expect(html).toContain("Live CDP Visual X-Ray Runner");

    const manifestRes = await fetch(`${running.url}/api/federation/manifest`);
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as Record<string, unknown>;
    expect(manifest.id).toBe("service:debugger");
    expect((manifest.couplingPolicy as Record<string, unknown>).allowCrossServiceCodeImports).toBe(false);
  });

  test("executes real workspace hook audit via GET /api/hooks/audit", async () => {
    const res = await fetch(`${running.url}/api/hooks/audit`);
    expect(res.status).toBe(200);
    const audit = (await res.json()) as Record<string, unknown>;
    expect(typeof audit.healthy).toBe("boolean");
    expect(Number(audit.filesScanned)).toBeGreaterThan(0);
    expect(typeof audit.totalHooks).toBe("number");
    expect(audit.summary).toBeDefined();
  });

  test("handles POST /api/probe/dev-loop per wire-contract.schema.json and persists in GET /api/handoffs", async () => {
    const schema = JSON.parse(readFileSync(WIRE_CONTRACT_PATH, "utf8")) as {
      defs: {
        DebuggerProbeReport: { required: string[] };
      };
    };
    const requiredKeys = schema.defs.DebuggerProbeReport.required;

    const handoffId = `handoff-test-${Date.now().toString(36)}`;
    const ticket = {
      handoffId,
      loopId: "loop-alpha-01",
      iteration: 2,
      fromService: "service:ide",
      toService: "service:debugger",
      phase: "DEBUGGER_PROBE",
      reason: "Verify multi-harness + hook state during dev-loop slice",
      targetUrl: "http://127.0.0.1:4128/",
      runLiveCdp: false,
      payload: { slice: "federated-ping-pong-test" },
      createdAt: new Date().toISOString(),
    };

    const probeRes = await fetch(`${running.url}/api/probe/dev-loop`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...running.authHeaders },
      body: JSON.stringify(ticket),
    });
    expect(probeRes.status).toBe(200);
    const report = (await probeRes.json()) as DebuggerProbeReport;

    // Validate every required wire-contract field
    for (const key of requiredKeys) {
      expect(report).toHaveProperty(key);
    }
    expect(report.service).toBe("service:debugger");
    expect(report.handoffId).toBe(handoffId);
    expect(report.loopId).toBe("loop-alpha-01");
    expect(report.iteration).toBe(2);
    expect(report.targetUrl).toBe("http://127.0.0.1:4128/");
    expect(Array.isArray(report.harnessesDetected)).toBe(true);
    expect(report.harnessesDetected).toContain("claude");
    expect(report.harnessesDetected).toContain("codex");
    expect(report.harnessesDetected).toContain("oma");
    expect(report.harnessesDetected).toContain("omc");
    expect(typeof report.passed).toBe("boolean");
    expect(Array.isArray(report.defects)).toBe(true);

    const allowedSeverities = new Set(["info", "warn", "error", "critical"]);
    for (const defect of report.defects) {
      expect(typeof defect.id).toBe("string");
      expect(allowedSeverities.has(defect.severity)).toBe(true);
      expect(typeof defect.source).toBe("string");
      expect(typeof defect.message).toBe("string");
      expect(typeof defect.remediation).toBe("string");
    }

    // Verify persistence via GET /api/handoffs
    const handoffsRes = await fetch(`${running.url}/api/handoffs`);
    expect(handoffsRes.status).toBe(200);
    const handoffsBody = (await handoffsRes.json()) as {
      ok: boolean;
      count: number;
      handoffs: Array<{ handoffId: string; probeId: string; loopId: string; iteration: number }>;
    };
    expect(handoffsBody.ok).toBe(true);
    expect(handoffsBody.count).toBeGreaterThanOrEqual(1);
    const persisted = handoffsBody.handoffs.find((h) => h.handoffId === handoffId);
    expect(persisted).toBeDefined();
    expect(persisted?.probeId).toBe(report.probeId);
    expect(persisted?.loopId).toBe("loop-alpha-01");
    expect(persisted?.iteration).toBe(2);
  });
});

describe("Strict Microservice Boundary Audit", () => {
  test("contains ZERO imports from automaton-ide or plugins/omc-automaton-ide anywhere in debugger-service/", () => {
    const files = collectSourceFiles(DEBUGGER_ROOT);
    expect(files.length).toBeGreaterThanOrEqual(3);

    const importSpecRe =
      /(?:import\s+[\s\S]*?\s+from\s+|export\s+[\s\S]*?\s+from\s+|import\s*\(\s*|require\s*\(\s*)["'`]([^"'`]+)["'`]/g;

    const violations: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      let match: RegExpExecArray | null;
      while ((match = importSpecRe.exec(src)) !== null) {
        const spec = match[1] ?? "";
        if (/(?:^|[\\/])automaton-ide(?:[\\/]|$)/i.test(spec) || /omc-automaton-ide/i.test(spec)) {
          violations.push(`${file} imports forbidden module: ${spec}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
