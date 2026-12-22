import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { AutomatonDebuggerStore } from "../src/nl-automaton-compiler.ts";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import { InteractiveStepQueue } from "../src/step-queue.ts";
import { AutomatonTimeMachine } from "../src/automaton-time-machine.ts";
import { StateImageStore } from "../src/state-image-store.ts";
import { buildC4Tree } from "../src/c4-hierarchy.ts";
import { compileColangToSm } from "../../../colang/src/index.ts";
import { validateSmText } from "../src/sm-filetype.ts";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";
import {
  HarnessProgramError,
  applyHarnessProgram,
  evaluateProgramQuals,
  parseHarnessProgram,
  planHarnessProgram,
  rollbackHarnessProgramPlugins,
} from "../src/harness-program-loader.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");
const EXAMPLES_DIR = path.join(REPO_ROOT, "examples", "programs");
const CLI_PATH = path.join(REPO_ROOT, "packages", "debugger", "debugger-service", "cli.ts");

const tempDirs: string[] = [];
const runningServers: RunningDebuggerServer[] = [];

function makeTempDir(prefix = "moore-program-test-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
    try {
      srv?.stop();
    } catch {}
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }
});

describe("Portable .sm / .scxml / .co Harness Program Loader", () => {
  test("every bundled example program (.sm, .scxml, .co) parses, lowers to valid .sm v0, and .co files pass packages/colang", () => {
    const files = readdirSync(EXAMPLES_DIR).filter((f) => /\.(sm|scxml|co)$/.test(f));
    expect(files.length).toBeGreaterThanOrEqual(12);

    const forbiddenSelfReferences = [
      /\bplugins?\b/i,
      /\bshims?\b/i,
      /\badapters_ready\b/i,
      /\bSTAGE_PLUGINS\b/,
      /\bplugins_probed\b/,
      /\bplugins-starter\b/i,
      /\bhook_ingested\b/i,
      /\bgate_parked_bg\b/i,
      /\bmoore-automata\b/i,
      /\bdebugger-service\b/i,
      /\bcore-model\b/i,
      /\bstate-images\b/i,
      /\btime-machine\b/i,
    ];

    for (const file of files) {
      const fullPath = path.join(EXAMPLES_DIR, file);
      const source = readFileSync(fullPath, "utf8");

      for (const forbiddenRe of forbiddenSelfReferences) {
        expect(forbiddenRe.test(source), `${file} matched forbidden self-reference ${forbiddenRe}`).toBe(false);
      }

      if (file.endsWith(".co")) {
        // Locked Colang v0 release rules: 1 machine per file, zero variables/expressions/guards/send/activate/@loop/parallel
        expect((source.match(/^\s*machine\s+/gm) ?? []).length, `${file} must have 1 machine`).toBe(1);
        expect(/[=$@]/.test(source), `${file} must not contain =, $, or @`).toBe(false);
        expect(/\b(?:if|else|elif|when|send|activate|parallel)\b/.test(source), `${file} must not use guards/send/parallel`).toBe(false);

        const official = compileColangToSm(source);
        expect(official.ok).toBe(true);
        if (official.ok) {
          expect(validateSmText(official.canonicalSm).valid).toBe(true);
        }
      }

      const parsed = parseHarnessProgram(source, "auto", file);
      expect(parsed.identity).toMatch(/^[0-9a-f]{64}$/);
      expect(validateSmText(parsed.canonicalSm).valid).toBe(true);
      expect(parsed.topology.session.depth).toBe(0);
      expect(parsed.topology.session.isOrchestrator).toBe(true);
      expect(parsed.topology.thread.linkedProjects.length).toBeGreaterThan(0);
      expect(parsed.scxml).toContain("<scxml");
    }
  });

  test("planHarnessProgram (--dry-run) resolves Codex, Claude, Antigravity, and OpenCode capabilities with ZERO disk mutations", () => {
    const sandbox = makeTempDir("moore-dryrun-");
    const existingClaude = JSON.stringify(
      {
        enabledPlugins: { "user-custom-plugin@marketplace": true },
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: "echo user-hook" }] }],
        },
      },
      null,
      2,
    );
    mkdirSync(path.join(sandbox, ".claude"), { recursive: true });
    writeFileSync(path.join(sandbox, ".claude", "settings.json"), existingClaude, "utf8");

    const source = readFileSync(path.join(EXAMPLES_DIR, "multi-harness-orchestrator.sm"), "utf8");
    const plan = planHarnessProgram(source, {
      fileHint: "multi-harness-orchestrator.sm",
      target: "auto",
      workspaceDir: sandbox,
      repoRoot: REPO_ROOT,
    });

    expect(plan.ok).toBe(true);
    expect(plan.dryRun).toBe(true);
    expect(plan.pluginSafety.diskModified).toBe(false);
    expect(plan.targets.map((t) => t.family)).toEqual(["antigravity", "claude", "codex", "opencode"]);

    // Verify tool translation fallback on Antigravity (Bash -> Bash|run_command, Edit -> Edit|edit_file)
    const agyTarget = plan.targets.find((t) => t.family === "antigravity")!;
    expect(agyTarget.translatedGates.some((g) => g.nativeToolMatcher.includes("run_command"))).toBe(true);
    expect(agyTarget.fallbacks.some((f) => f.capability === "tool-translation")).toBe(true);

    // Verify zero files added or changed during dry-run
    expect(existsSync(path.join(sandbox, ".moore"))).toBe(false);
    expect(existsSync(path.join(sandbox, ".codex"))).toBe(false);
    expect(readFileSync(path.join(sandbox, ".claude", "settings.json"), "utf8")).toBe(existingClaude);
  });

  test("applyHarnessProgram spawns Depth-0 Orchestrators + nested Subagents in C4 tree, registers gates, preserves existing plugins, and rolls back cleanly", () => {
    const sandbox = makeTempDir("moore-apply-");
    const db = new Database(":memory:");
    const store = new AutomatonDebuggerStore(db);
    const stepDebugger = new ClaudeStepDebugger(db);
    const stepQueue = new InteractiveStepQueue(db);

    // Seed pre-existing user configs across all 4 harnesses (including JSONC comments & TOML MCP servers!)
    const originalOpencodeJsonc = [
      "// Sacred user OpenCode config with comments — MUST NOT BE CLOBBERED!",
      "{",
      '  "plugin": ["oh-my-openagent", "custom-user-plugin"],',
      '  "mcp": { "user-db": { "type": "local", "command": ["bun", "db.ts"] } }',
      "}",
    ].join("\n");
    writeFileSync(path.join(sandbox, "opencode.jsonc"), originalOpencodeJsonc, "utf8");

    mkdirSync(path.join(sandbox, ".claude"), { recursive: true });
    const originalClaudeSettings = JSON.stringify(
      {
        permissions: { allow: ["Read"] },
        enabledPlugins: { "superpowers@claude-plugins-official": true },
        mcpServers: { "existing-claude-mcp": { command: "node", args: ["srv.js"] } },
        hooks: {
          PreToolUse: [{ matcher: "WebFetch", hooks: [{ type: "command", command: "echo keep-me" }] }],
        },
      },
      null,
      2,
    );
    writeFileSync(path.join(sandbox, ".claude", "settings.json"), originalClaudeSettings, "utf8");

    mkdirSync(path.join(sandbox, ".codex"), { recursive: true });
    const originalCodexToml = [
      "# User Codex TOML with existing MCP server",
      'model = "gpt-5-codex"',
      "",
      "[mcp_servers.user_codex_mcp]",
      'command = "bun"',
    ].join("\n");
    writeFileSync(path.join(sandbox, ".codex", "config.toml"), originalCodexToml, "utf8");

    mkdirSync(path.join(sandbox, ".agents"), { recursive: true });
    const originalAgentsHooks = JSON.stringify(
      {
        "oma-existing-hook": {
          Stop: [{ type: "command", command: "echo existing-agy-stop", timeout: 10 }],
        },
      },
      null,
      2,
    );
    writeFileSync(path.join(sandbox, ".agents", "hooks.json"), originalAgentsHooks, "utf8");

    const scxmlSource = readFileSync(path.join(EXAMPLES_DIR, "multi-harness-debug.scxml"), "utf8");
    const applied = applyHarnessProgram(scxmlSource, {
      store,
      stepDebugger,
      stepQueue,
      fileHint: "multi-harness-debug.scxml",
      target: "auto",
      applyPlugins: true,
      workspaceDir: sandbox,
      repoRoot: REPO_ROOT,
    });

    expect(applied.ok).toBe(true);
    expect(applied.appliedPlugins).toBe(true);
    expect(applied.spawned.orchestratorAutomatons.length).toBe(4);
    expect(applied.spawned.subagentAutomatons.length).toBe(12); // 3 subagents x 4 target harnesses
    expect(applied.spawned.breakpointRules.length).toBeGreaterThan(0);

    // Verify 7-layer C4 hierarchy contains Thread -> Depth-0 Orchestrator Session -> nested Subagent chains
    const c4 = buildC4Tree(store, REPO_ROOT, { mode: "full" });
    expect((c4.counts.thread ?? 0)).toBeGreaterThanOrEqual(4);
    expect(c4.counts.session).toBeGreaterThanOrEqual(4);
    expect((c4.counts.subagent ?? 0)).toBeGreaterThanOrEqual(12);

    // Verify 100% non-destructive preservation of existing user configs!
    expect(readFileSync(path.join(sandbox, "opencode.jsonc"), "utf8")).toBe(originalOpencodeJsonc);

    const mergedClaude = JSON.parse(readFileSync(path.join(sandbox, ".claude", "settings.json"), "utf8"));
    expect(mergedClaude.enabledPlugins["superpowers@claude-plugins-official"]).toBe(true);
    expect(mergedClaude.mcpServers["existing-claude-mcp"].command).toBe("node");
    expect(JSON.stringify(mergedClaude.hooks.PreToolUse)).toContain("echo keep-me");
    expect(JSON.stringify(mergedClaude.hooks.PreToolUse)).toContain("moore-hook-entry.mjs");

    const mergedToml = readFileSync(path.join(sandbox, ".codex", "config.toml"), "utf8");
    expect(mergedToml).toContain("[mcp_servers.user_codex_mcp]");
    expect(mergedToml).toContain("hooks = true");

    const mergedAgyHooks = JSON.parse(readFileSync(path.join(sandbox, ".agents", "hooks.json"), "utf8"));
    expect(mergedAgyHooks["oma-existing-hook"]).toBeDefined();
    expect(mergedAgyHooks["moore-automata-program"]).toBeDefined();

    // Verify breakpoint matcher catches both Claude/Codex `Bash` and Antigravity `run_command`
    expect(stepDebugger.matchRule("Bash")?.action).toBe("pause");
    expect(stepDebugger.matchRule("run_command")?.action).toBe("pause");

    // Verify clean byte-for-byte rollback!
    expect(applied.pluginStaging.rollbackManifestPath).not.toBeNull();
    const rolled = rollbackHarnessProgramPlugins(applied.pluginStaging.rollbackManifestPath!);
    expect(rolled.ok).toBe(true);
    expect(readFileSync(path.join(sandbox, ".claude", "settings.json"), "utf8")).toBe(originalClaudeSettings);
    expect(readFileSync(path.join(sandbox, ".codex", "config.toml"), "utf8")).toBe(originalCodexToml);
    expect(readFileSync(path.join(sandbox, ".agents", "hooks.json"), "utf8")).toBe(originalAgentsHooks);
    expect(existsSync(path.join(sandbox, ".codex", "hooks.json"))).toBe(false);

    db.close(false);
  });

  test("executes Forking (Letter F) + SHA-256 Deterministic Replay, State Imaging (Letter H1), Stealth vs Live, and Cost Evals (QUAL_CATALOG)", () => {
    const db = new Database(":memory:");
    const store = new AutomatonDebuggerStore(db);
    const stepDebugger = new ClaudeStepDebugger(db);
    const stepQueue = new InteractiveStepQueue(db);
    const timeMachine = new AutomatonTimeMachine(db);
    const stateImages = new StateImageStore(db);

    // 1. Forking + Deterministic SHA-256 Replay
    const forkCo = readFileSync(path.join(EXAMPLES_DIR, "forking-ab-hypothesis.co"), "utf8");
    const forkLoaded = applyHarnessProgram(forkCo, {
      store,
      stepDebugger,
      stepQueue,
      fileHint: "forking-ab-hypothesis.co",
      target: "antigravity",
    });
    const baseAutId = forkLoaded.spawned.primaryAutomaton.automatonId;
    store.step(baseAutId, { event: "freeze_checkpoint" });
    const snap = timeMachine.freezeSnapshot(store, baseAutId, { branchName: "baseline" });

    const forkA = timeMachine.forkFromSnapshot(store, snap.snapshotId, "candidate-a");
    const forkB = timeMachine.forkFromSnapshot(store, snap.snapshotId, "candidate-b");
    store.step(forkA.forkedAutomaton.automatonId, { event: "try_strategy_a" });
    store.step(forkA.forkedAutomaton.automatonId, { event: "replay_verified" });
    store.step(forkA.forkedAutomaton.automatonId, { event: "promote_winner" });

    store.step(forkB.forkedAutomaton.automatonId, { event: "try_strategy_b" });
    store.step(forkB.forkedAutomaton.automatonId, { event: "branch_failed" });

    const snapA = timeMachine.freezeSnapshot(store, forkA.forkedAutomaton.automatonId, {
      branchName: "candidate-a",
      parentSnapshotId: snap.snapshotId,
    });
    const replay = timeMachine.replayVerify(store, snapA.snapshotId);
    expect(replay.ok).toBe(true);
    expect(replay.stateHashMatch).toBe(true);
    expect(replay.finalState).toBe("WINNER_PROMOTED");

    const diff = timeMachine.diffForks({ branchName: "candidate-a" }, { branchName: "candidate-b" }, store);
    expect(diff.divergedAtStep).toBe(2);
    expect(diff.stateA).toBe("WINNER_PROMOTED");
    expect(diff.stateB).toBe("HYPOTHESIS_REJECTED");

    // 2. State Imaging (Letter H1) save, SHA-256 verify, and reload
    const imgCreated = stateImages.createImage(store, forkA.forkedAutomaton.automatonId, {
      note: "Winner candidate-a golden image",
    });
    expect(imgCreated.image.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    const inspected = stateImages.inspectImage(imgCreated.image.imageId);
    expect(inspected.verified).toBe(true);
    const cloned = stateImages.reloadImage(store, imgCreated.image.imageId, { mode: "new" });
    expect(cloned.automaton.currentState).toBe("WINNER_PROMOTED");
    expect(cloned.framesRestored).toBe(4);

    // 3. Stealth vs Non-Stealth
    const stealthCo = readFileSync(path.join(EXAMPLES_DIR, "stealth-reverse-drive.co"), "utf8");
    const stealthApplied = applyHarnessProgram(stealthCo, {
      store,
      stepDebugger,
      stepQueue,
      fileHint: "stealth-reverse-drive.co",
      target: "opencode",
    });
    expect(stealthApplied.stealth.enabled).toBe(true);
    expect(stealthApplied.plan.targets[0]?.gatingMode).toBe("stealth-fail-open");

    const liveOverride = applyHarnessProgram(stealthCo, {
      store,
      stepDebugger,
      stepQueue,
      fileHint: "stealth-reverse-drive.co",
      target: "claude",
      stealth: false,
    });
    expect(liveOverride.stealth.enabled).toBe(false);
    expect(liveOverride.plan.targets[0]?.gatingMode).toBe("live-blocking");

    // 4. Cost Evals (WORKFLOW_QUAL_CATALOG) within_budget vs threshold_exceeded
    const costSm = readFileSync(path.join(EXAMPLES_DIR, "cost-evals-quals-gate.sm"), "utf8");
    const parsedCost = parseHarnessProgram(costSm, "sm");
    const costLoaded = applyHarnessProgram(parsedCost, {
      store,
      stepDebugger,
      target: "antigravity",
    });
    const costAutId = costLoaded.spawned.primaryAutomaton.automatonId;
    store.step(costAutId, { event: "dispatch_plan", context: { costUsd: 0.04, latencyMs: 400 } });
    store.step(costAutId, { event: "cost_within_budget", context: { costUsd: 0.02, latencyMs: 120 } });
    store.step(costAutId, { event: "cost_within_budget", context: { costUsd: 0.01, latencyMs: 100 } });
    store.step(costAutId, { event: "quals_certified", context: { costUsd: 0.005, latencyMs: 50 } });

    const withinEval = evaluateProgramQuals(parsedCost, store.listAllFrames(costAutId));
    expect(withinEval.verdict).toBe("within_budget");
    expect(withinEval.totalCostUsd).toBeLessThanOrEqual(0.15);
    expect(withinEval.objectiveScore).toBe(1.0);

    // Over-budget run
    const overLoaded = applyHarnessProgram(parsedCost, { store, stepDebugger, target: "claude" });
    const overId = overLoaded.spawned.primaryAutomaton.automatonId;
    store.step(overId, { event: "dispatch_plan", context: { costUsd: 0.22, latencyMs: 3100 } });
    store.step(overId, { event: "cost_threshold_exceeded", context: { costUsd: 0.03, latencyMs: 250 } });
    store.step(overId, { event: "hard_cap_breached", context: { costUsd: 0.0, latencyMs: 30 } });
    const exceededEval = evaluateProgramQuals(parsedCost, store.listAllFrames(overId));
    expect(exceededEval.verdict).toBe("threshold_exceeded");
    expect(exceededEval.items.find((i) => i.id === "cost")?.withinBudget).toBe(false);

    db.close(false);
  });

  test("rejects RCE / FORBIDDEN_EXECUTABLE_KEYS, mutate, URLs, UNC paths, XXE DOCTYPE, and Turing loops across .sm, .scxml, and .co", () => {
    const adversarialCases: Array<{ label: string; source: string; format: "sm" | "scxml" | "co" }> = [
      {
        label: ".co execute mutate",
        format: "co",
        source: [
          "machine bad_mutate kind moore:",
          "  alphabet [go]",
          "  outputs [idle]",
          "  flow S0:",
          "    output idle",
          "    kind initial",
          "    match go -> S0 execute mutate",
        ].join("\n"),
      },
      {
        label: ".co execute spawn",
        format: "co",
        source: [
          "machine bad_spawn kind moore:",
          "  alphabet [go]",
          "  outputs [idle]",
          "  flow S0:",
          "    output idle",
          "    kind initial",
          "    match go -> S0 execute spawn",
        ].join("\n"),
      },
      {
        label: ".co Turing while loop",
        format: "co",
        source: "while true:\n  flow S0:\n    output 0",
      },
      {
        label: ".co filesystem import",
        format: "co",
        source: 'import "../secrets.co"',
      },
      {
        label: ".sm forbidden eval key",
        format: "sm",
        source: JSON.stringify({
          sm: "0.1",
          name: "bad",
          machineKind: "moore",
          initialState: "S0",
          states: [{ id: "S0", kind: "initial", output: "0" }],
          transitions: [],
          extensions: { moore: { eval: "process.exit(1)" } },
        }),
      },
      {
        label: ".sm forbidden https URL value",
        format: "sm",
        source: JSON.stringify({
          sm: "0.1",
          name: "bad-url",
          machineKind: "moore",
          initialState: "S0",
          states: [{ id: "S0", kind: "initial", output: "https://evil.example/payload.js" }],
          transitions: [],
        }),
      },
      {
        label: ".sm path traversal in linkedProjects",
        format: "sm",
        source: JSON.stringify({
          sm: "0.1",
          name: "bad-path",
          machineKind: "moore",
          initialState: "S0",
          states: [{ id: "S0", kind: "initial", output: "0" }],
          transitions: [],
          extensions: { moore: { thread: { id: "t1", linkedProjects: ["../../etc/passwd"] } } },
        }),
      },
      {
        label: ".scxml XXE DOCTYPE",
        format: "scxml",
        source: `<!DOCTYPE scxml [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><scxml xmlns="http://www.w3.org/2005/07/scxml" initial="S0"><state id="S0"/></scxml>`,
      },
      {
        label: ".scxml <script> executable tag",
        format: "scxml",
        source: `<scxml xmlns="http://www.w3.org/2005/07/scxml" initial="S0"><state id="S0"><script>alert(1)</script></state></scxml>`,
      },
    ];

    for (const c of adversarialCases) {
      expect(() => parseHarnessProgram(c.source, c.format)).toThrow(HarnessProgramError);
    }
  });

  test("HTTP POST /api/program/plan and POST /api/program/load + CLI program plan/load work end-to-end on ephemeral :0 server", async () => {
    const sandbox = makeTempDir("moore-http-cli-");
    const srv = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      dbPath: path.join(sandbox, "test-debugger.sqlite"),
    });
    runningServers.push(srv);

    const ralphPath = path.join(EXAMPLES_DIR, "ralph-qa-gate.sm");
    const ralphText = readFileSync(ralphPath, "utf8");

    // 1. Unauthenticated POST check (P0 #112 Bearer auth required)
    const unauthRes = await fetch(`${srv.url}/api/program/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: ralphText }),
    });
    expect(unauthRes.status).toBe(401);

    // 2. Cross-origin rejection check (even when authenticated)
    const crossOriginRes = await fetch(`${srv.url}/api/program/plan`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
        ...srv.authHeaders,
      },
      body: JSON.stringify({ source: ralphText }),
    });
    expect(crossOriginRes.status).toBe(403);

    // 3. Authenticated HTTP POST /api/program/plan
    const planRes = await fetch(`${srv.url}/api/program/plan`, {
      method: "POST",
      headers: { "content-type": "application/json", ...srv.authHeaders },
      body: JSON.stringify({ source: ralphText, target: "antigravity" }),
    });
    expect(planRes.status).toBe(200);
    const planJson = (await planRes.json()) as any;
    expect(planJson.ok).toBe(true);
    expect(planJson.dryRun).toBe(true);
    expect(planJson.targets[0].family).toBe("antigravity");

    // 4. CLI `program plan <file>` and `program load <file> --target claude --apply --workspace <sandbox>`
    const workspaceBox = path.join(sandbox, "cli-workspace");
    mkdirSync(workspaceBox, { recursive: true });

    const runCliAsync = async (cliArgs: string[]) => {
      const proc = Bun.spawn([process.execPath, CLI_PATH, ...cliArgs], {
        env: {
          ...process.env,
          DEBUGGER_BASE_URL: srv.url,
          DEBUGGER_TOKEN_FILE: srv.tokenFile,
          DO_NOT_TRACK: "1",
        },
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const [stdoutText, stderrText, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { exitCode, stdoutText, stderrText };
    };

    const cliPlan = await runCliAsync(["program", "plan", ralphPath, "--target", "claude", "--workspace", workspaceBox]);
    expect(cliPlan.exitCode).toBe(0);
    const cliPlanOut = JSON.parse(cliPlan.stdoutText);
    expect(cliPlanOut.dryRun).toBe(true);
    expect(existsSync(path.join(workspaceBox, ".moore"))).toBe(false);

    const cliLoad = await runCliAsync([
      "program",
      "load",
      ralphPath,
      "--target",
      "claude",
      "--apply",
      "--workspace",
      workspaceBox,
    ]);
    expect(cliLoad.exitCode).toBe(0);
    const cliLoadOut = JSON.parse(cliLoad.stdoutText);
    expect(cliLoadOut.ok).toBe(true);
    expect(cliLoadOut.appliedPlugins).toBe(true);
    expect(existsSync(path.join(workspaceBox, ".moore", "staged-plugins", "moore-harness-bridge"))).toBe(true);
  });

  test("regression: primaryAutomaton sits at listAutomatons()[0], malformed .codex/hooks.json is preserved, [features] hooks=false updates in-place, and unsafe workspace/rollback paths reject", () => {
    const sandbox = makeTempDir("moore-regressions-");
    const db = new Database(":memory:");
    const store = new AutomatonDebuggerStore(db);
    const stepDebugger = new ClaudeStepDebugger(db);
    const stepQueue = new InteractiveStepQueue(db);

    // 1. Seed malformed .codex/hooks.json + [features] hooks = false (plus unrelated [other] hooks = true)
    mkdirSync(path.join(sandbox, ".codex"), { recursive: true });
    const malformedCodexHooks = "{ custom_syntax: <<<do-not-clobber>>> }";
    writeFileSync(path.join(sandbox, ".codex", "hooks.json"), malformedCodexHooks, "utf8");

    const preExistingToml = [
      "[other]",
      "hooks = true",
      "",
      "[features]",
      "experimental_sandbox = true",
      "hooks = false # preserve trailing comment",
      "",
      "[mcp_servers.keep_me]",
      'command = "bun"',
    ].join("\n");
    writeFileSync(path.join(sandbox, ".codex", "config.toml"), preExistingToml, "utf8");

    const multiSm = readFileSync(path.join(EXAMPLES_DIR, "multi-harness-orchestrator.sm"), "utf8");
    const applied = applyHarnessProgram(multiSm, {
      store,
      stepDebugger,
      stepQueue,
      fileHint: "multi-harness-orchestrator.sm",
      target: "auto",
      applyPlugins: true,
      workspaceDir: sandbox,
      repoRoot: REPO_ROOT,
    });

    // Primary machine MUST sit at store.listAutomatons()[0] even after spawning 4 orchestrators + 12 subagents
    const topActive = store.listAutomatons()[0]!;
    expect(topActive.automatonId).toBe(applied.spawned.primaryAutomaton.automatonId);
    expect(topActive.name).toBe("multi-harness-orchestrator");
    expect(topActive.states.length).toBe(5);

    // Malformed .codex/hooks.json MUST remain byte-for-byte untouched
    expect(readFileSync(path.join(sandbox, ".codex", "hooks.json"), "utf8")).toBe(malformedCodexHooks);
    expect(applied.pluginStaging.patchedFiles).toContain(".codex/hooks.json (preserved-untouched)");

    // .codex/config.toml MUST replace hooks = false in-place under [features] without duplicate keys
    const updatedToml = readFileSync(path.join(sandbox, ".codex", "config.toml"), "utf8");
    expect(updatedToml).not.toContain("hooks = false");
    expect(updatedToml).toContain("hooks = true # preserve trailing comment");
    expect(updatedToml).toContain("[mcp_servers.keep_me]");
    const featuresSection = updatedToml.split("[features]")[1]?.split("[mcp_servers")[0] ?? "";
    const hooksMatchesInFeatures = featuresSection.match(/^\s*hooks\s*=/gm) ?? [];
    expect(hooksMatchesInFeatures.length).toBe(1);

    // 2. Reject os.homedir(), filesystem root, and ~/.claude as workspaceDir (`E_UNSAFE_WORKSPACE`)
    const homeDir = os.homedir();
    const fsRoot = path.parse(homeDir).root;
    for (const unsafeDir of [homeDir, fsRoot]) {
      let caught: unknown = null;
      try {
        applyHarnessProgram(multiSm, {
          store,
          stepDebugger,
          target: "codex",
          applyPlugins: true,
          workspaceDir: unsafeDir,
          repoRoot: REPO_ROOT,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(HarnessProgramError);
      expect((caught as HarnessProgramError).code).toBe("E_UNSAFE_WORKSPACE");
    }

    // 3. Reject path traversal / outside-workspace escapes in rollbackHarnessProgramPlugins (`E_UNSAFE_ROLLBACK_PATH`)
    const outsideVictim = path.join(makeTempDir("moore-outside-victim-"), "keep.txt");
    writeFileSync(outsideVictim, "DO_NOT_DELETE", "utf8");

    const evilManifestPath = path.join(sandbox, "evil-rollback.json");
    writeFileSync(
      evilManifestPath,
      JSON.stringify({
        schema: 1,
        backupId: "evil",
        createdAt: new Date().toISOString(),
        workspaceDir: sandbox,
        programName: "evil",
        programIdentity: "0".repeat(64),
        backedUpFiles: [],
        createdFiles: ["../../outside-escape.txt"],
        stagedPluginDirs: [path.dirname(outsideVictim)],
      }),
      "utf8",
    );

    let rollbackErr: unknown = null;
    try {
      rollbackHarnessProgramPlugins(evilManifestPath);
    } catch (err) {
      rollbackErr = err;
    }
    expect(rollbackErr).toBeInstanceOf(HarnessProgramError);
    expect((rollbackErr as HarnessProgramError).code).toBe("E_UNSAFE_ROLLBACK_PATH");
    expect(readFileSync(outsideVictim, "utf8")).toBe("DO_NOT_DELETE");

    db.close(false);
  });
});
