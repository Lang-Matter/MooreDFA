// windows-hide-guard: exempt-test-fixture
import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  auditHooksConfig,
  dryRunHook,
  listMods,
  profileHookLatency,
} from "../src/hook-debugger.ts";

const WORKSPACE_ROOT = resolve(import.meta.dir, "..", "..", "..");
const PLUGIN_ROOT = resolve(import.meta.dir, "..");
const tempDir = mkdtempSync(join(tmpdir(), "omc-hook-debugger-test-"));

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Ignore Windows file-handle cleanup races in temp dir
  }
});

describe("auditHooksConfig & listMods (real workspace + synthetic defect detection)", () => {
  test("audits this real workspace (.claude/settings.json + plugins/*/hooks/hooks.json + Mods)", () => {
    const report = auditHooksConfig(WORKSPACE_ROOT);

    expect(report.filesScanned).toBeGreaterThanOrEqual(4);
    expect(report.totalHooks).toBeGreaterThanOrEqual(2);
    expect(report.totalMods).toBeGreaterThanOrEqual(3);

    const settingsCfg = report.configs.find((c) => c.source === "settings");
    expect(settingsCfg).toBeDefined();
    expect(settingsCfg?.validJson).toBe(true);
    expect(settingsCfg?.hooks.some((h) => h.event === "SubagentStop" && h.scriptExists === true)).toBe(true);

    const modsSummary = listMods(WORKSPACE_ROOT);
    const modPlugins = modsSummary.mods.map((m) => m.pluginName);
    expect(modPlugins).toContain("omc-automaton-ide");
    expect(modPlugins).toContain("omc-eval-comparator");
    expect(modPlugins).toContain("omc-hook-debugger");

    for (const targetName of ["omc-automaton-ide", "omc-eval-comparator", "omc-hook-debugger"]) {
      const mod = modsSummary.mods.find((m) => m.pluginName === targetName);
      expect(mod?.exists).toBe(true);
      expect(mod?.exportsRegisterOn).toBe(true);
      expect(mod?.allGatingHooksProtected).toBe(true);
    }
  });

  test("detects invalid event names, broken \\b regex anchors, invalid regexes, missing scripts, and missing .catch handlers", () => {
    const brokenRoot = join(tempDir, "broken-workspace");
    mkdirSync(join(brokenRoot, ".claude"), { recursive: true });
    mkdirSync(join(brokenRoot, "plugins", "bad-mod", "hooks"), { recursive: true });

    writeFileSync(
      join(brokenRoot, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          NotARealEvent: [
            {
              matcher: "ui-builder\\b-extra",
              hooks: [{ type: "command", command: "bun .claude/hooks/does-not-exist.mjs" }],
            },
          ],
          PreToolUse: [
            {
              matcher: "[unclosed-regex",
              hooks: [{ type: "command", command: "bun -e \"process.exit(0)\"" }],
            },
          ],
        },
      }),
    );

    writeFileSync(
      join(brokenRoot, "plugins", "bad-mod", "hooks", "hooks.json"),
      JSON.stringify({ modules: ["./register.js"] }),
    );
    writeFileSync(
      join(brokenRoot, "plugins", "bad-mod", "hooks", "register.js"),
      `export function register(on) {
        on('agent.spawn', async ($, e, next) => next(e));
      }\n`,
    );

    const report = auditHooksConfig(brokenRoot);
    const codes = report.findings.map((f) => f.code);

    expect(report.healthy).toBe(false);
    expect(codes).toContain("UNKNOWN_HOOK_EVENT");
    expect(codes).toContain("BROKEN_WORD_BOUNDARY_ANCHOR");
    expect(codes).toContain("MISSING_HOOK_SCRIPT");
    expect(codes).toContain("INVALID_MATCHER_REGEX");
    expect(codes).toContain("MOD_MISSING_CATCH_HANDLER");
  });
});

describe("dryRunHook & profileHookLatency (real subprocess execution of workspace hooks)", () => {
  test("dry-runs real .claude/hooks/fitness-ratchet.mjs --hook via subprocess", async () => {
    const trace = await dryRunHook(
      "bun .claude/hooks/fitness-ratchet.mjs --hook",
      {
        hook_event_name: "SubagentStop",
        agent_name: "ui-builder",
        cwd: WORKSPACE_ROOT,
      },
      { cwd: WORKSPACE_ROOT },
    );

    expect(trace.timedOut).toBe(false);
    expect(trace.exitCode).toBe(0);
    expect(trace.latencyMs).toBeGreaterThan(0);
    expect(["allow", "block"]).toContain(trace.outcome);
    if (trace.outcome === "block") {
      expect(trace.parsedOutput?.decision).toBe("block");
      expect(trace.reason).toContain("Fitness Ratchet");
    }
  });

  test("dry-runs real plugins/omc-automaton-ide/hooks/ralph-stop-gate.mjs in both allow and real SQLite-locked block modes", async () => {
    const stopGateScript = join(WORKSPACE_ROOT, "plugins", "omc-automaton-ide", "hooks", "ralph-stop-gate.mjs");

    // 1. Unlocked (non-existent DB) -> allows stop cleanly
    const allowTrace = await dryRunHook(
      ["bun", stopGateScript],
      { hook_event_name: "Stop", cwd: tempDir },
      {
        cwd: WORKSPACE_ROOT,
        env: { OMC_AUTOMATON_DB: join(tempDir, "nonexistent-ralph.sqlite") },
      },
    );
    expect(allowTrace.exitCode).toBe(0);
    expect(allowTrace.outcome).toBe("allow");
    expect(allowTrace.latencyMs).toBeGreaterThan(0);

    // 2. Real locked SQLite DB with 2/8 loops -> emits JSON {"decision":"block", "reason":"..."}
    const lockedDbPath = join(tempDir, "ralph-locked.sqlite");
    const db = new Database(lockedDbPath, { create: true });
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE ralph_ledger (loop INTEGER, quality_score REAL, bar_required REAL, gate_verdict TEXT);
      INSERT INTO meta (key, value) VALUES
        ('ralph_lock', 'true'),
        ('ralph_min_loops', '8'),
        ('ralph_approved', 'false'),
        ('spend_usd', '4.25'),
        ('budget_cap_usd', '30');
      INSERT INTO ralph_ledger (loop, quality_score, bar_required, gate_verdict) VALUES
        (1, 78, 95, 'ITERATE'),
        (2, 84, 95, 'ITERATE');
    `);
    db.close();

    const blockTrace = await dryRunHook(
      ["bun", stopGateScript],
      { hook_event_name: "Stop", cwd: WORKSPACE_ROOT },
      {
        cwd: WORKSPACE_ROOT,
        env: { OMC_AUTOMATON_DB: lockedDbPath },
      },
    );
    expect(blockTrace.exitCode).toBe(0);
    expect(blockTrace.outcome).toBe("block");
    expect(blockTrace.decision).toBe("block");
    expect(blockTrace.parsedOutput?.decision).toBe("block");
    expect(blockTrace.reason).toContain("RALPH STOP GATE ACTIVE");
    expect(blockTrace.reason).toContain("2/8");
  });

  test("profiles hook latency across multiple real subprocess runs", async () => {
    const profile = await profileHookLatency(
      "bun plugins/omc-automaton-ide/hooks/ralph-stop-gate.mjs",
      { hook_event_name: "Stop", cwd: tempDir },
      3,
      {
        cwd: WORKSPACE_ROOT,
        env: { OMC_AUTOMATON_DB: join(tempDir, "profile-missing.sqlite") },
      },
    );

    expect(profile.iterations).toBe(3);
    expect(profile.traces).toHaveLength(3);
    expect(profile.minMs).toBeGreaterThan(0);
    expect(profile.maxMs).toBeGreaterThanOrEqual(profile.minMs);
    expect(profile.p95Ms).toBeGreaterThanOrEqual(profile.p50Ms);
    expect(profile.consistentOutcome).toBe(true);
    expect(profile.outcomes.allow).toBe(3);
  });
});

describe("Stdio MCP Server (live child-process JSON-RPC 2.0 test)", () => {
  test("hook-debugger-mcp.mjs exposes 4 real tools and executes all 4 over stdio", async () => {
    const mcpScript = join(PLUGIN_ROOT, "scripts", "hook-debugger-mcp.mjs");

    const proc = Bun.spawn(["bun", mcpScript], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        HOOK_DEBUGGER_WORKSPACE_ROOT: WORKSPACE_ROOT,
      },
    });

    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "hook_audit_workspace",
          arguments: { targetDir: "." },
        },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "hook_list_mods",
          arguments: { targetDir: "." },
        },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "hook_dryrun_event",
          arguments: {
            command: "bun .claude/hooks/fitness-ratchet.mjs --hook",
            payload: { hook_event_name: "SubagentStop", agent_name: "ui-builder" },
          },
        },
      },
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "hook_latency_profile",
          arguments: {
            command: "bun plugins/omc-automaton-ide/hooks/ralph-stop-gate.mjs",
            payload: { hook_event_name: "Stop", cwd: tempDir },
            iterations: 2,
          },
        },
      },
    ];

    proc.stdin.write(requests.map((r) => JSON.stringify(r)).join("\n") + "\n");
    proc.stdin.end();

    const stdoutText = await new Response(proc.stdout).text();
    const stderrText = await new Response(proc.stderr).text();
    const exitCode = await proc.exited;

    expect(stderrText).toBe("");
    expect(exitCode).toBe(0);

    const responses = stdoutText
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    expect(responses).toHaveLength(6);

    const initRes = responses.find((r) => r.id === 1);
    expect(initRes.result.serverInfo.name).toBe("omc-hook-debugger");

    const listRes = responses.find((r) => r.id === 2);
    const toolNames = listRes.result.tools.map((t: { name: string }) => t.name);
    expect(toolNames).toEqual([
      "hook_audit_workspace",
      "hook_dryrun_event",
      "hook_list_mods",
      "hook_latency_profile",
    ]);

    const auditPayload = JSON.parse(responses.find((r) => r.id === 3).result.content[0].text);
    expect(auditPayload.ok).toBe(true);
    expect(auditPayload.report.filesScanned).toBeGreaterThanOrEqual(4);

    const modsPayload = JSON.parse(responses.find((r) => r.id === 4).result.content[0].text);
    expect(modsPayload.ok).toBe(true);
    expect(modsPayload.count).toBeGreaterThanOrEqual(3);

    const dryRunPayload = JSON.parse(responses.find((r) => r.id === 5).result.content[0].text);
    expect(dryRunPayload.ok).toBe(true);
    expect(dryRunPayload.trace.exitCode).toBe(0);
    expect(dryRunPayload.trace.latencyMs).toBeGreaterThan(0);

    const profilePayload = JSON.parse(responses.find((r) => r.id === 6).result.content[0].text);
    expect(profilePayload.ok).toBe(true);
    expect(profilePayload.profile.iterations).toBe(2);
    expect(profilePayload.profile.avgMs).toBeGreaterThan(0);
  });
});
