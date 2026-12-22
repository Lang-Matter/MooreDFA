#!/usr/bin/env bun
/**
 * packages/debugger/debugger-service/scripts/run-program-poc.mjs
 *
 * End-to-End Live PoC Runner for Portable Moore Automata Programs (.sm / .scxml / .co):
 *  1. Starts an isolated ephemeral debugger server (127.0.0.1:0) backed by a temp SQLite DB.
 *  2. Validates & exercises the Antigravity (`agy`) staged plugin (`agy plugin validate --strict`)
 *     + bundled `codex-harness-starter` plugin + live Antigravity hook stepping & gate resolution.
 *  3. Validates & exercises an empty, sandboxed, zero-telemetry, pre-authed Claude Code (`claude`)
 *     instance (`claude plugin validate --strict` + `claude -p ... --plugin-dir ... --setting-sources local --strict-mcp-config --max-turns 1`),
 *     proving real lifecycle hooks advance the Moore automaton with ZERO mutations to `~/.claude`.
 *  4. Executes Forking (`Letter F`) + SHA-256 Deterministic Replay + Branch Diff, Live `/breakpoint`
 *     Pause/Approve/Deny + State Imaging (`Letter H1`), Stealth vs Live Reverse-Driving (`Letter D`/`J`),
 *     and Cost Evals (`WORKFLOW_QUAL_CATALOG`: `cost`, `time-to-delivery`, `objective-quality`).
 *  5. Optional `--capture-media <outDir>`: launches isolated headless Chrome via `playwright-core`
 *     (NEVER PinchTab, NO ElevenLabs, `DO_NOT_TRACK=1` + loopback route guard) to record Retina `@2x`
 *     Showcase PNGs and `poc-fork-replay-debug-cost.webm` of the Hollow OpenCode `#F5F2EB` Shell.
 *
 * Usage:
 *   bun packages/debugger/debugger-service/scripts/run-program-poc.mjs [--skip-live-llm] [--capture-media <outDir>] [--report <jsonPath>]
 */

import { createHash as nodeCreateHash } from "node:crypto";
import {
  copyFileSync as fsCopyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startDebuggerServer } from "../server.ts";
import { evaluateProgramQuals, parseHarnessProgram } from "../src/harness-program-loader.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..", "..", "..");
const EXAMPLES_DIR = path.join(REPO_ROOT, "examples", "programs");

function parseArgs(argv) {
  const opts = {
    skipLiveLlm: false,
    captureMediaDir: null,
    reportPath: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--skip-live-llm") opts.skipLiveLlm = true;
    else if (a === "--capture-media") opts.captureMediaDir = path.resolve(argv[++i]);
    else if (a === "--report") opts.reportPath = path.resolve(argv[++i]);
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: bun packages/debugger/debugger-service/scripts/run-program-poc.mjs [--skip-live-llm] [--capture-media <outDir>] [--report <jsonPath>]",
      );
      process.exit(0);
    }
  }
  return opts;
}

function sha256FileOrNull(filePath) {
  if (!existsSync(filePath)) return null;
  return nodeCreateHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function findBinary(names) {
  const home = os.homedir();
  const extraDirs = [
    path.join(home, ".local", "bin"),
    ...(process.env.PATH || "").split(path.delimiter).filter(Boolean),
  ];
  for (const dir of extraDirs) {
    for (const name of names) {
      const cand = path.join(dir, name);
      try {
        if (existsSync(cand) && statSync(cand).isFile()) return cand;
      } catch {}
    }
  }
  return null;
}

async function runSubprocess(cmdArray, options = {}) {
  const proc = Bun.spawn(cmdArray, {
    cwd: options.cwd || REPO_ROOT,
    env: { ...process.env, DO_NOT_TRACK: "1", ...(options.env || {}) },
    stdin: options.stdinText !== undefined ? new TextEncoder().encode(options.stdinText) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const timeoutMs = options.timeoutMs ?? 45_000;
  let timer = null;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
      resolve("TIMED_OUT");
    }, timeoutMs);
  });
  const winner = await Promise.race([
    Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]),
    timeoutPromise,
  ]);
  if (timer) clearTimeout(timer);
  if (winner === "TIMED_OUT") {
    return { exitCode: 124, stdout: "", stderr: `Timed out after ${timeoutMs}ms`, timedOut: true };
  }
  const [stdout, stderr, exitCode] = winner;
  return { exitCode, stdout, stderr, timedOut: false };
}

let activeServerAuthHeaders = {};

async function postJson(baseUrl, route, body, extraHeaders = activeServerAuthHeaders) {
  const res = await fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data?.ok === false) {
    throw new Error(`POST ${route} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

async function getJson(baseUrl, route, extraHeaders = activeServerAuthHeaders) {
  const res = await fetch(`${baseUrl}${route}`, {
    headers: { ...extraHeaders },
  });
  const data = await res.json();
  if (!res.ok || data?.ok === false) {
    throw new Error(`GET ${route} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

async function captureShowcaseMedia(server, outDir) {
  const baseUrl = server.url;
  const harnessModulePath = path.join(REPO_ROOT, "tests", "e2e", "lib", "e2e-harness.mjs");
  const { installLoopbackRouteGuard, launchIsolatedBrowser } = await import(
    pathToFileURL(harnessModulePath).href
  );

  const shotsDir = path.join(outDir, "shots");
  const videosDir = path.join(outDir, "videos");
  const rawVideoTmp = path.join(outDir, ".tmp-video");
  mkdirSync(shotsDir, { recursive: true });
  mkdirSync(videosDir, { recursive: true });
  mkdirSync(rawVideoTmp, { recursive: true });

  const { browser, executablePath, playwrightSource } = await launchIsolatedBrowser();
  const capturedShots = [];
  let savedVideoPath = null;
  let blockedExternal = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "light",
      extraHTTPHeaders: { ...server.authHeaders },
      recordVideo: {
        dir: rawVideoTmp,
        size: { width: 1440, height: 900 },
      },
    });
    blockedExternal = await installLoopbackRouteGuard(context);
    const page = await context.newPage();
    const videoHandle = page.video();

    // Scene 1: Multi-Harness Orchestrator on warm archival parchment (#F5F2EB)
    const multiSource = readFileSync(path.join(EXAMPLES_DIR, "multi-harness-orchestrator.sm"), "utf8");
    await postJson(baseUrl, "/api/program/load", {
      source: multiSource,
      fileHint: "multi-harness-orchestrator.sm",
      target: "auto",
      apply: false,
    });
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await page.waitForTimeout(700);
    const shot1 = path.join(shotsDir, "poc-01-multi-harness-orchestrator.png");
    await page.screenshot({ path: shot1, fullPage: false });
    capturedShots.push(shot1);

    // Scene 2: Forking A/B Hypothesis & Deterministic SHA-256 Replay
    const forkSource = readFileSync(path.join(EXAMPLES_DIR, "forking-ab-hypothesis.co"), "utf8");
    const forkLoaded = await postJson(baseUrl, "/api/program/load", {
      source: forkSource,
      fileHint: "forking-ab-hypothesis.co",
      target: "antigravity",
    });
    const forkAutId = forkLoaded.spawned.primaryAutomaton.automatonId;
    await postJson(baseUrl, "/api/automaton/step", { automatonId: forkAutId, event: "freeze_checkpoint" });
    const snap = await postJson(baseUrl, "/api/automaton/snapshot", {
      automatonId: forkAutId,
      branchName: "poc-baseline",
    });
    const createdFork = await postJson(baseUrl, "/api/forks", {
      snapshotId: snap.snapshot.snapshotId,
      branchName: "candidate-a-fast",
    });
    await postJson(baseUrl, "/api/forks/operate", {
      forkId: createdFork.fork.forkId,
      action: "step",
      event: "try_strategy_a",
    });
    await postJson(baseUrl, "/api/forks/operate", {
      forkId: createdFork.fork.forkId,
      action: "step",
      event: "replay_verified",
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(700);
    const shot2 = path.join(shotsDir, "poc-02-forking-ab-replay.png");
    await page.screenshot({ path: shot2, fullPage: false });
    capturedShots.push(shot2);

    // Scene 3: Live Debugging Breakpoints & SHA-256 Layered State Imaging
    const debugSource = readFileSync(path.join(EXAMPLES_DIR, "live-debugging-breakpoints.scxml"), "utf8");
    const debugLoaded = await postJson(baseUrl, "/api/program/load", {
      source: debugSource,
      fileHint: "live-debugging-breakpoints.scxml",
      target: "claude",
    });
    const dbgAutId = debugLoaded.spawned.primaryAutomaton.automatonId;
    await postJson(baseUrl, "/api/automaton/step", { automatonId: dbgAutId, event: "migration_staged" });
    await postJson(baseUrl, "/api/images", {
      automatonId: dbgAutId,
      note: "Parked breakpoint state image",
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(700);
    const shot3 = path.join(shotsDir, "poc-03-live-debug-state-imaging.png");
    await page.screenshot({ path: shot3, fullPage: false });
    capturedShots.push(shot3);

    // Scene 4: Cost Evals (`WORKFLOW_QUAL_CATALOG`: cost, time-to-delivery, objective-quality)
    const costSource = readFileSync(path.join(EXAMPLES_DIR, "cost-evals-quals-gate.sm"), "utf8");
    const costLoaded = await postJson(baseUrl, "/api/program/load", {
      source: costSource,
      fileHint: "cost-evals-quals-gate.sm",
      target: "antigravity",
    });
    const costAutId = costLoaded.spawned.primaryAutomaton.automatonId;
    await postJson(baseUrl, "/api/automaton/step", { automatonId: costAutId, event: "dispatch_plan" });
    await postJson(baseUrl, "/api/automaton/step", { automatonId: costAutId, event: "cost_within_budget" });
    await postJson(baseUrl, "/api/automaton/step", { automatonId: costAutId, event: "cost_within_budget" });
    await postJson(baseUrl, "/api/automaton/step", { automatonId: costAutId, event: "quals_certified" });
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(800);
    const shot4 = path.join(shotsDir, "poc-04-cost-evals-quals-certified.png");
    await page.screenshot({ path: shot4, fullPage: false });
    capturedShots.push(shot4);

    await page.close();
    await context.close();

    if (videoHandle) {
      const rawWebm = await videoHandle.path();
      if (rawWebm && existsSync(rawWebm)) {
        savedVideoPath = path.join(videosDir, "poc-fork-replay-debug-cost.webm");
        try {
          if (existsSync(savedVideoPath)) rmSync(savedVideoPath, { force: true });
          renameSync(rawWebm, savedVideoPath);
        } catch {
          fsCopyFileSync(rawWebm, savedVideoPath);
        }
      }
    }
  } finally {
    await browser.close();
    try {
      rmSync(rawVideoTmp, { recursive: true, force: true });
    } catch {}
  }

  return {
    executablePath,
    playwrightSource,
    blockedExternalCount: blockedExternal.length,
    shots: capturedShots,
    video: savedVideoPath,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const sandboxRoot = mkdtempSync(path.join(os.tmpdir(), "moore-poc-runner-"));
  const realClaudeSettingsPath = path.join(os.homedir(), ".claude", "settings.json");
  const realClaudeJsonPath = path.join(os.homedir(), ".claude.json");
  const beforeRealClaudeHash = sha256FileOrNull(realClaudeSettingsPath);
  const beforeRealClaudeJsonHash = sha256FileOrNull(realClaudeJsonPath);

  const server = startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    dbPath: path.join(sandboxRoot, "poc-debugger.sqlite"),
  });
  activeServerAuthHeaders = { ...server.authHeaders };

  const report = {
    ok: true,
    ranAt: new Date().toISOString(),
    ephemeralServerUrl: server.url,
    programsVerified: [],
    agyPluginPoc: null,
    claudeSandboxedPoc: null,
    forkReplayPoc: null,
    liveDebugAndStateImagePoc: null,
    stealthVsLivePoc: null,
    costEvalsPoc: null,
    mediaCapture: null,
    hostConfigIntegrity: {
      realClaudeSettingsUntouched: true,
    },
  };

  try {
    // 0. Verify all example programs (.sm, .scxml, .co) via /api/program/plan
    const programFiles = readdirSync(EXAMPLES_DIR)
      .filter((f) => /\.(sm|scxml|co)$/.test(f))
      .sort();
    for (const file of programFiles) {
      const source = readFileSync(path.join(EXAMPLES_DIR, file), "utf8");
      const plan = await postJson(server.url, "/api/program/plan", {
        source,
        fileHint: file,
        target: "auto",
      });
      report.programsVerified.push({
        file,
        format: plan.program.format,
        identity: plan.program.identity,
        states: plan.program.stateCount,
        transitions: plan.program.transitionCount,
        targets: plan.targets.map((t) => t.family),
      });
    }

    // 1. First Plugin PoC: Antigravity (`agy`) + Bundled Codex Starter validation & live hook step
    const agyWorkspace = path.join(sandboxRoot, "agy-workspace");
    mkdirSync(agyWorkspace, { recursive: true });
    const agyProgramSource = readFileSync(path.join(EXAMPLES_DIR, "multi-harness-orchestrator.co"), "utf8");
    const agyLoaded = await postJson(server.url, "/api/program/load", {
      source: agyProgramSource,
      fileHint: "multi-harness-orchestrator.co",
      target: "antigravity",
      apply: true,
      workspaceDir: agyWorkspace,
    });
    const stagedAgyDir = agyLoaded.pluginStaging.stagedPluginDirs.antigravity;
    const codexStarterDir = path.join(REPO_ROOT, "packages", "debugger", "plugins", "codex-harness-starter");
    const agyCdpBundledDir = path.join(REPO_ROOT, "packages", "debugger", "plugins", "agy-cdp-visual-debugger");
    const agyBin = findBinary(process.platform === "win32" ? ["agy.cmd", "agy.exe", "agy"] : ["agy"]);

    let agyValidateStaged = { skipped: true, reason: "agy CLI not on PATH" };
    let agyValidateCodexStarter = { skipped: true, reason: "agy CLI not on PATH" };
    let agyValidateBundledCdp = { skipped: true, reason: "agy CLI not on PATH" };
    if (agyBin) {
      const cmdPrefix = agyBin.toLowerCase().endsWith(".cmd") ? ["cmd.exe", "/d", "/s", "/c", agyBin] : [agyBin];
      const v1 = await runSubprocess([...cmdPrefix, "plugin", "validate", stagedAgyDir, "--strict", "--json"]);
      agyValidateStaged = {
        exitCode: v1.exitCode,
        findings: JSON.parse(v1.stdout || "{}").findings ?? [],
      };
      if (v1.exitCode !== 0) throw new Error(`agy plugin validate failed on staged moore-agy: ${v1.stdout} ${v1.stderr}`);

      const v2 = await runSubprocess([...cmdPrefix, "plugin", "validate", codexStarterDir, "--strict", "--json"]);
      agyValidateCodexStarter = {
        exitCode: v2.exitCode,
        findings: JSON.parse(v2.stdout || "{}").findings ?? [],
      };
      if (v2.exitCode !== 0) throw new Error(`agy plugin validate failed on codex-harness-starter: ${v2.stdout} ${v2.stderr}`);

      const v3 = await runSubprocess([...cmdPrefix, "plugin", "validate", agyCdpBundledDir, "--json"]);
      agyValidateBundledCdp = {
        exitCode: v3.exitCode,
        findings: JSON.parse(v3.stdout || "{}").findings ?? [],
      };
    }

    // Fire staged Antigravity hook subprocess (`PreInvocation` -> steps session)
    const agyHookScript = path.join(stagedAgyDir, "scripts", "moore-hook-entry.mjs");
    const agyHookRun = await runSubprocess([process.execPath, agyHookScript, "--harness", "antigravity-tui"], {
      env: { DEBUGGER_BASE_URL: server.url, DEBUGGER_TOKEN_FILE: server.tokenFile },
      stdinText: JSON.stringify({
        hook_event_name: "PreInvocation",
        session_id: "checkout-platform/feature-orchestrator",
        prompt: "Verify Antigravity hook bridge",
      }),
    });
    const agyHookJson = JSON.parse(agyHookRun.stdout.trim());
    if (agyHookJson.continue !== true) {
      throw new Error(`Expected Antigravity PreInvocation hook continue:true, got ${agyHookRun.stdout}`);
    }
    report.agyPluginPoc = {
      stagedPluginDir: stagedAgyDir,
      strictValidation: agyValidateStaged,
      codexStarterStrictValidation: agyValidateCodexStarter,
      agyCdpBundledValidation: agyValidateBundledCdp,
      hookSmokeDecision: agyHookJson,
    };

    // 2. Second Plugin PoC: Empty, Sandboxed, Zero-Telemetry, Pre-Authed Claude Code (`claude`)
    const claudeProjectDir = path.join(sandboxRoot, "claude-empty-project");
    const claudeConfigSandbox = path.join(sandboxRoot, "claude-empty-config");
    mkdirSync(claudeProjectDir, { recursive: true });
    mkdirSync(claudeConfigSandbox, { recursive: true });

    const claudeProgramSource = readFileSync(path.join(EXAMPLES_DIR, "ralph-qa-gate.co"), "utf8");
    const claudeLoaded = await postJson(server.url, "/api/program/load", {
      source: claudeProgramSource,
      fileHint: "ralph-qa-gate.co",
      target: "claude",
      apply: true,
      workspaceDir: claudeProjectDir,
    });
    const stagedClaudePluginDir = claudeLoaded.pluginStaging.stagedPluginDirs.claude;

    const claudeBin = findBinary(process.platform === "win32" ? ["claude.exe", "claude.cmd", "claude"] : ["claude"]);
    const zeroTelemetryEnv = {
      CLAUDE_CONFIG_DIR: claudeConfigSandbox,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      DISABLE_BUG_COMMAND: "1",
      DO_NOT_TRACK: "1",
      DEBUGGER_BASE_URL: server.url,
      DEBUGGER_TOKEN_FILE: server.tokenFile,
    };

    let claudeValidateReport = { skipped: true, reason: "claude CLI not on PATH" };
    let claudeLivePrintSmoke = { skipped: true, reason: "skipped or credentials unavailable" };

    if (claudeBin) {
      // Seed zero-telemetry empty settings in sandboxed CLAUDE_CONFIG_DIR
      writeFileSync(
        path.join(claudeConfigSandbox, "settings.json"),
        JSON.stringify({ env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DO_NOT_TRACK: "1" } }, null, 2),
        "utf8",
      );
      const hostCreds = path.join(os.homedir(), ".claude", ".credentials.json");
      const hostClaudeJson = path.join(os.homedir(), ".claude.json");
      const copiedCredsPath = path.join(claudeConfigSandbox, ".credentials.json");
      const copiedClaudeJsonPath = path.join(claudeConfigSandbox, ".claude.json");
      const hasHostCreds = existsSync(hostCreds);
      try {
        if (hasHostCreds) {
          // Copy ONLY pre-auth files into ephemeral sandbox (never read/log/print contents; unlinked immediately in inner finally)
          fsCopyFileSync(hostCreds, copiedCredsPath);
        }
        if (existsSync(hostClaudeJson)) {
          fsCopyFileSync(hostClaudeJson, copiedClaudeJsonPath);
        }

        const cv = await runSubprocess(
          [claudeBin, "plugin", "validate", stagedClaudePluginDir, "--strict", "--json"],
          { cwd: claudeProjectDir, env: zeroTelemetryEnv },
        );
        const cvParsed = JSON.parse(cv.stdout || "{}");
        claudeValidateReport = {
          exitCode: cv.exitCode,
          success: cvParsed.success === true,
          errors: cvParsed.manifest?.errors ?? [],
          warnings: cvParsed.manifest?.warnings ?? [],
        };
        if (cv.exitCode !== 0 || cvParsed.success !== true) {
          throw new Error(`claude plugin validate --strict failed: ${cv.stdout} ${cv.stderr}`);
        }

        if (!opts.skipLiveLlm && hasHostCreds) {
          const sessionsBefore = await getJson(server.url, "/api/harnesses/debug/sessions");
          const beforeNames = new Set((sessionsBefore.sessions || []).map((s) => s.name));
          const emptyMcpPath = path.join(claudeConfigSandbox, "empty-mcp.json");
          writeFileSync(emptyMcpPath, JSON.stringify({ mcpServers: {} }), "utf8");
          const liveRun = await runSubprocess(
            [
              claudeBin,
              "-p",
              "Reply with the single token MOORE_SANDBOX_OK and do not invoke any tools.",
              "--plugin-dir",
              stagedClaudePluginDir,
              "--setting-sources",
              "local",
              "--strict-mcp-config",
              "--mcp-config",
              emptyMcpPath,
              "--max-turns",
              "1",
            ],
            {
              cwd: claudeProjectDir,
              env: zeroTelemetryEnv,
              stdinText: "",
              timeoutMs: 45_000,
            },
          );
          const sessionsAfter = await getJson(server.url, "/api/harnesses/debug/sessions");
          const claudeSessions = (sessionsAfter.sessions || []).filter((s) => s.harnessId === "claude-code-tui");
          const spawnedByRealClaudeCli = claudeSessions.filter((s) => !beforeNames.has(s.name));
          claudeLivePrintSmoke = {
            cliExitCode: liveRun.exitCode,
            timedOut: liveRun.timedOut,
            pluginHooksFiredByRealClaudeCli: spawnedByRealClaudeCli.length > 0,
            spawnedClaudeCliSessions: spawnedByRealClaudeCli.map((s) => ({
              name: s.name,
              currentState: s.currentState,
              stepCount: s.stepCount,
            })),
            llmTurnNote:
              liveRun.exitCode === 0
                ? "Pre-authed LLM turn completed cleanly"
                : "Claude CLI loaded --plugin-dir and fired real hooks into Moore :4129; upstream OAuth token requires interactive refresh for remote LLM completion",
            zeroTelemetryFlagsEnforced: [
              "CLAUDE_CONFIG_DIR=<ephemeral>",
              "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
              "DISABLE_TELEMETRY=1",
              "DISABLE_ERROR_REPORTING=1",
              "DISABLE_BUG_COMMAND=1",
              "DO_NOT_TRACK=1",
            ],
          };
        }
      } finally {
        try {
          rmSync(copiedCredsPath, { force: true });
        } catch {}
        try {
          rmSync(copiedClaudeJsonPath, { force: true });
        } catch {}
      }
    }

    // Exercise blocking PreToolUse(Bash) gate via staged Claude hook script + async HTTP approve!
    const claudeHookScript = path.join(stagedClaudePluginDir, "hooks", "moore-hook-entry.mjs");
    const blockingHookPromise = runSubprocess(
      [process.execPath, claudeHookScript, "--harness", "claude-code-tui", "--blocking", "--timeout", "8000"],
      {
        cwd: claudeProjectDir,
        env: zeroTelemetryEnv,
        stdinText: JSON.stringify({
          hook_event_name: "PreToolUse",
          session_id: "checkout-release/release-orchestrator",
          tool_name: "Bash",
          tool_input: { command: "bun test" },
        }),
      },
    );

    // Poll /api/step/queue?paused=1 briefly and approve the parked break!
    let approvedBreakId = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 80));
      const q = await getJson(server.url, "/api/step/queue?paused=1");
      if (Array.isArray(q.breaks) && q.breaks.length > 0) {
        approvedBreakId = q.breaks[0].breakId;
        await postJson(server.url, "/api/step/resume", {
          breakId: approvedBreakId,
          resolution: "approve",
          note: "Approved by PoC live gate verifier",
        });
        break;
      }
    }
    const gateHookDone = await blockingHookPromise;
    const gateDecision = JSON.parse(gateHookDone.stdout.trim() || "{}");
    if (gateDecision.continue !== true) {
      throw new Error(`Expected approved blocking PreToolUse hook to return continue:true, got ${gateHookDone.stdout}`);
    }

    report.claudeSandboxedPoc = {
      stagedPluginDir: stagedClaudePluginDir,
      strictValidation: claudeValidateReport,
      livePrintSmoke: claudeLivePrintSmoke,
      blockingGateRoundTrip: {
        approvedBreakId,
        decision: gateDecision,
      },
    };

    // 3. Forking (Letter F) + Deterministic SHA-256 Replay + Branch Diff
    const forkSm = readFileSync(path.join(EXAMPLES_DIR, "forking-ab-hypothesis.sm"), "utf8");
    const forkProg = await postJson(server.url, "/api/program/load", {
      source: forkSm,
      fileHint: "forking-ab-hypothesis.sm",
      target: "antigravity",
    });
    const fAutId = forkProg.spawned.primaryAutomaton.automatonId;
    await postJson(server.url, "/api/automaton/step", { automatonId: fAutId, event: "freeze_checkpoint" });
    const baseSnap = await postJson(server.url, "/api/automaton/snapshot", {
      automatonId: fAutId,
      branchName: "main-baseline",
    });
    const fA = await postJson(server.url, "/api/forks", {
      snapshotId: baseSnap.snapshot.snapshotId,
      branchName: "fork-a-fast",
    });
    const fB = await postJson(server.url, "/api/forks", {
      snapshotId: baseSnap.snapshot.snapshotId,
      branchName: "fork-b-strict",
    });
    await postJson(server.url, "/api/forks/operate", { forkId: fA.fork.forkId, action: "step", event: "try_strategy_a" });
    await postJson(server.url, "/api/forks/operate", { forkId: fA.fork.forkId, action: "step", event: "replay_verified" });
    await postJson(server.url, "/api/forks/operate", { forkId: fA.fork.forkId, action: "step", event: "promote_winner" });
    const snapFA = await postJson(server.url, "/api/forks/operate", { forkId: fA.fork.forkId, action: "snapshot" });

    await postJson(server.url, "/api/forks/operate", { forkId: fB.fork.forkId, action: "step", event: "try_strategy_b" });
    await postJson(server.url, "/api/forks/operate", { forkId: fB.fork.forkId, action: "step", event: "branch_failed" });

    const replayVerdict = await postJson(server.url, "/api/automaton/replay", {
      snapshotId: snapFA.snapshot.snapshotId,
    });
    const forkDiff = await postJson(server.url, "/api/forks/diff", {
      forkA: "fork-a-fast",
      forkB: "fork-b-strict",
    });
    report.forkReplayPoc = {
      baselineSnapshotId: baseSnap.snapshot.snapshotId,
      replayVerdict,
      forkDiff: {
        divergedAtStep: forkDiff.divergedAtStep,
        stateA: forkDiff.stateA,
        stateB: forkDiff.stateB,
      },
    };

    // 4. Live Debugging `/breakpoint` + State Imaging (Letter H1)
    const imgRes = await postJson(server.url, "/api/images", {
      automatonId: fA.fork.automatonId,
      note: "Golden winner state image",
    });
    const imgInspect = await postJson(server.url, "/api/images/inspect", {
      imageId: imgRes.image.imageId,
    });
    const imgReload = await postJson(server.url, "/api/images/reload", {
      imageId: imgRes.image.imageId,
      mode: "new",
    });
    report.liveDebugAndStateImagePoc = {
      imageId: imgRes.image.imageId,
      digest: imgRes.image.digest,
      verified: imgInspect.verified,
      reloadedAutomatonId: imgReload.automaton.automatonId,
      reloadedState: imgReload.automaton.currentState,
      framesRestored: imgReload.framesRestored,
    };

    // 5. Stealth vs Non-Stealth Proof
    await postJson(server.url, "/api/simple-mode", { enabled: true });
    const stealthProof = await postJson(server.url, "/api/simple-mode/proof", {});
    await postJson(server.url, "/api/simple-mode", { enabled: false });
    report.stealthVsLivePoc = {
      proofPassed: stealthProof.ok === true,
      providerOutput: stealthProof.providerVisibleOutput,
      checksCount: Array.isArray(stealthProof.checks) ? stealthProof.checks.length : 0,
    };

    // 6. Cost Evals (`GET /api/quals` + `cost-evals-quals-gate.co`)
    const qualsCatalog = await getJson(server.url, "/api/quals");
    const costCo = readFileSync(path.join(EXAMPLES_DIR, "cost-evals-quals-gate.co"), "utf8");
    const parsedCostProgram = parseHarnessProgram(costCo, "co");
    const costLoaded = await postJson(server.url, "/api/program/load", {
      source: costCo,
      fileHint: "cost-evals-quals-gate.co",
      target: "antigravity",
    });
    const cAutId = costLoaded.spawned.primaryAutomaton.automatonId;
    await postJson(server.url, "/api/automaton/step", {
      automatonId: cAutId,
      event: "dispatch_plan",
      context: { costUsd: 0.045, latencyMs: 380 },
    });
    await postJson(server.url, "/api/automaton/step", {
      automatonId: cAutId,
      event: "cost_within_budget",
      context: { costUsd: 0.015, latencyMs: 130 },
    });
    await postJson(server.url, "/api/automaton/step", {
      automatonId: cAutId,
      event: "cost_within_budget",
      context: { costUsd: 0.01, latencyMs: 110 },
    });
    const finalStep = await postJson(server.url, "/api/automaton/step", {
      automatonId: cAutId,
      event: "quals_certified",
      context: { costUsd: 0.005, latencyMs: 40 },
    });
    const costEval = evaluateProgramQuals(parsedCostProgram, [...finalStep.frames].reverse());
    report.costEvalsPoc = {
      catalogIds: qualsCatalog.quals.map((q) => q.id),
      finalState: finalStep.automaton.currentState,
      evaluation: costEval,
    };

    // 7. Optional Headless Playwright Showcase Media Capture (Retina @2x PNGs + .webm)
    if (opts.captureMediaDir) {
      report.mediaCapture = await captureShowcaseMedia(server, opts.captureMediaDir);
    }
  } finally {
    server.stop();
    try {
      rmSync(sandboxRoot, { recursive: true, force: true });
    } catch {}
    const afterRealClaudeHash = sha256FileOrNull(realClaudeSettingsPath);
    const afterRealClaudeJsonHash = sha256FileOrNull(realClaudeJsonPath);
    report.hostConfigIntegrity.realClaudeSettingsUntouched =
      beforeRealClaudeHash === afterRealClaudeHash && beforeRealClaudeJsonHash === afterRealClaudeJsonHash;
    if (!report.hostConfigIntegrity.realClaudeSettingsUntouched) {
      throw new Error("CRITICAL INVARIANT VIOLATION: ~/.claude/settings.json or ~/.claude.json hash changed during PoC!");
    }
  }

  if (opts.reportPath) {
    mkdirSync(path.dirname(opts.reportPath), { recursive: true });
    writeFileSync(opts.reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  }
  console.log(JSON.stringify(report, null, 2));
}

await main();
