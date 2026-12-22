#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const IS_SMOKE = process.argv.slice(2).includes("--smoke");

const sandboxRoot = mkdtempSync(join(tmpdir(), "moore-demo-"));
const workspaceRoot = join(sandboxRoot, "workspace");
const dataDir = join(sandboxRoot, "data");
const fakeHome = join(sandboxRoot, "home");
mkdirSync(workspaceRoot, { recursive: true });
mkdirSync(dataDir, { recursive: true });
mkdirSync(fakeHome, { recursive: true });

const ENV_OVERRIDES = {
  HOME: fakeHome,
  USERPROFILE: fakeHome,
  XDG_CONFIG_HOME: join(fakeHome, ".config"),
  XDG_DATA_HOME: join(fakeHome, ".local", "share"),
  DO_NOT_TRACK: "1",
};
const previousEnv = {};
for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
  previousEnv[key] = process.env[key];
  process.env[key] = value;
}

let running = null;
let cleaned = false;

function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    running?.stop();
  } catch {}
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    rmSync(sandboxRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {}
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cleanup();
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}
process.on("exit", cleanup);

const MOCK_SESSIONS = [
  { harness: "antigravity-gui", thread: "moore-core", session: "ses-pill-solver", subagents: ["frontend-engineer"] },
  { harness: "claude-code-tui", thread: "harness-adapters", session: "ses-bridge-sync", subagents: ["architecture-reviewer", "stealth-proof"] },
  { harness: "codex-tui", thread: "moore-core", session: "ses-automaton-verify", subagents: ["debug-investigator"] },
  { harness: "moore-kernel", thread: "evals-ci", session: "ses-combinatorial", subagents: ["qa-reviewer"] },
];

const MOCK_NL = [
  "Start at PLAN.",
  "PLAN -> BUILD on ready.",
  "BUILD -> VERIFY on built.",
  "If VERIFY fails, loop back to BUILD.",
  "VERIFY -> DONE on green.",
  "Accept at DONE.",
].join("\n");

const MOORE_B_SESSION_NAME = "harness-session:opencode-tui:moore-core/ses-paper-shell";

function encodedSessionName(spec) {
  const subs = spec.subagents.map((sub) => `:sub:${sub}`).join("");
  return `harness-session:${spec.harness}:${spec.thread}/${spec.session}${subs}`;
}

async function dispatch(runningServer, verb, args) {
  const res = await fetch(`${runningServer.url}/api/reverse/dispatch`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: runningServer.url,
      ...runningServer.authHeaders,
    },
    body: JSON.stringify({ verb, origin: "cli", args }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new Error(`demo seed ${verb} failed (${res.status}): ${data?.error ?? "unknown error"}`);
  }
  return data;
}

async function seedDemo(runningServer, mooreBNaturalLanguage) {
  for (const spec of MOCK_SESSIONS) {
    await dispatch(runningServer, "compile", { name: encodedSessionName(spec), naturalLanguage: MOCK_NL });
    await Bun.sleep(3);
  }
  await dispatch(runningServer, "compile", { name: MOORE_B_SESSION_NAME, naturalLanguage: mooreBNaturalLanguage });
}

async function smokeCheck(runningServer, requiredLevels) {
  const rootRes = await fetch(`${runningServer.url}/`);
  const html = await rootRes.text();
  if (rootRes.status !== 200) throw new Error(`GET / returned HTTP ${rootRes.status}`);
  if (!html.includes("Agentic Harness Debugger")) throw new Error("Hollow Shell HTML marker missing");

  const treeRes = await fetch(`${runningServer.url}/api/c4/tree?mode=full`);
  if (treeRes.status !== 200) throw new Error(`GET /api/c4/tree?mode=full returned HTTP ${treeRes.status}`);
  const tree = await treeRes.json();
  const counts = tree.counts ?? {};
  for (const level of requiredLevels) {
    if (!(Number(counts[level]) > 0)) {
      throw new Error(`C4 full tree missing ${level} level: ${JSON.stringify(counts)}`);
    }
  }

  const listRes = await fetch(`${runningServer.url}/api/automaton/list`);
  if (listRes.status !== 200) throw new Error(`GET /api/automaton/list returned HTTP ${listRes.status}`);
  const list = await listRes.json();
  const names = (list.automatons ?? []).map((automaton) => automaton.name);
  if (!names.includes(MOORE_B_SESSION_NAME)) {
    throw new Error("moore-machine-b seed automaton not present in /api/automaton/list");
  }
  const mooreB = (list.automatons ?? []).find((automaton) => automaton.name === MOORE_B_SESSION_NAME);
  if (!mooreB || !Array.isArray(mooreB.states) || mooreB.states.length < 4) {
    throw new Error("moore-machine-b seed missing its 4 states");
  }
  if (!list.active || !names.includes(list.active.name)) {
    throw new Error("expected /api/automaton/list to expose an active automaton");
  }
  return { counts, automatonCount: names.length, active: list.active.name };
}

async function main() {
  const { startDebuggerServer } = await import("../packages/debugger/debugger-service/server.ts");
  const { OMC_WORKFLOW_PRESETS } = await import("../packages/debugger/debugger-service/src/omc-feature-bridge.ts");
  const { C4_EXTENDED_LEVELS } = await import("../packages/debugger/debugger-service/src/c4-hierarchy.ts");

  const mooreBPreset = OMC_WORKFLOW_PRESETS.find((preset) => preset.id === "moore-machine-b");
  if (!mooreBPreset) throw new Error("moore-machine-b preset not found");

  running = startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot,
    dbPath: join(dataDir, "demo.sqlite"),
    tokenFile: join(dataDir, "session-token"),
  });

  await seedDemo(running, mooreBPreset.naturalLanguage);
  const panelUrl = `http://127.0.0.1:${running.port}/?panels=2`;
  console.log(`[demo] Moore Automata Hollow Shell: ${panelUrl}`);
  console.log(`[demo] temp sandbox: ${sandboxRoot}`);

  if (IS_SMOKE) {
    const levels = C4_EXTENDED_LEVELS.map((level) => level.id);
    const result = await smokeCheck(running, levels);
    console.log(
      `[demo] smoke OK (levels=${levels.length}, automata=${result.automatonCount}, threads=${result.counts.thread}, sessions=${result.counts.session}, subagents=${result.counts.subagent})`,
    );
    cleanup();
    process.exit(0);
  }

  await new Promise(() => {});
}

main().catch((err) => {
  console.error(`[demo] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  cleanup();
  process.exit(1);
});
