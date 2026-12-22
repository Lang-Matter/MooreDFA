#!/usr/bin/env bun
// windows-hide-guard: exempt-test-fixture
/**
 * Live E2E verification: installed OpenCode plugin hooks -> sidecar (127.0.0.1:4139)
 * -> Moore Automaton reverse-driver (127.0.0.1:4129) -> screenshot capture
 * -> private no-review screenshot repo push.
 *
 * Prerequisites: isolated Moore debugger service running at MOORE_BASE_URL (default :4129),
 * sidecar running at MOORE_SIDECAR_URL (default :4139), plugin installed at
 * ~/.config/opencode/plugins/moore-automaton/index.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const sidecarUrl = (process.env.MOORE_SIDECAR_URL || "http://127.0.0.1:4139").replace(/\/+$/, "");
const mooreUrl = (process.env.MOORE_BASE_URL || "http://127.0.0.1:4129").replace(/\/+$/, "");
const pluginPath =
  process.env.MOORE_E2E_PLUGIN_PATH ||
  path.join(os.homedir(), ".config", "opencode", "plugins", "moore-automaton", "index.ts");
const sessionID = process.env.MOORE_E2E_SESSION || `ses_e2e_moore_${Date.now().toString(36)}`;
const repo = process.env.MOORE_SCREENSHOT_REPO || "";

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function gh(args: string[]) {
  const res = spawnSync("gh", args, { encoding: "utf8", timeout: 20000 });
  return { status: res.status ?? -1, stdout: (res.stdout || "").trim(), stderr: (res.stderr || "").trim() };
}

async function waitForSession(minCaptures: number, timeoutMs = 150000) {
  const start = Date.now();
  for (;;) {
    const status = (await fetch(`${sidecarUrl}/api/status`).then((r) => r.json())) as any;
    const session = status.sessions?.find((s: any) => s.sessionID === sessionID);
    if (session && session.captures >= minCaptures && status.queueDepth === 0) return { status, session };
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timeout waiting for ${sessionID}: ${JSON.stringify(status)}`);
    }
    await delay(1000);
  }
}

process.env.MOORE_SIDECAR_AUTOSTART = "0";
process.env.MOORE_SIDECAR_URL = sidecarUrl;

const pluginModule = await import(pathToFileURL(pluginPath).href);
const plugin = pluginModule.default;
if (!plugin || plugin.id !== "moore-automaton" || typeof plugin.setup !== "function") {
  throw new Error(`installed plugin contract invalid: ${pluginPath}`);
}

const hooks = new Map<string, (event: any) => any>();
const ctx = {
  location: { directory: process.cwd() },
  session: {
    hook: async (name: string, cb: (event: any) => any) => {
      hooks.set(`session:${name}`, cb);
    },
  },
  tool: {
    hook: async (name: string, cb: (event: any) => any) => {
      hooks.set(`tool:${name}`, cb);
    },
  },
};
await plugin.setup(ctx);

const health = (await fetch(`${sidecarUrl}/health`).then((r) => r.json())) as any;
if (!health.ok) throw new Error("sidecar health not ok");
const manifest = (await fetch(`${mooreUrl}/api/moore/object-manifest`).then((r) => r.json())) as any;
if (!manifest.ok) throw new Error("Moore manifest not ok");

await hooks.get("session:prompt")!({ sessionID, prompt: { text: "Live E2E: model this session as a Moore automaton" } });
await delay(700);
await hooks.get("tool:execute.after")!({
  sessionID,
  tool: "write",
  status: "completed",
  input: { path: "C:/workspace/e2e-demo.ts" },
});
await delay(700);
await hooks.get("session:experimental.idle")!({ properties: { sessionID } });

const { status, session } = await waitForSession(3);

const automatonList = (await fetch(`${mooreUrl}/api/automaton/list`).then((r) => r.json())) as any;
const automaton = (automatonList.automatons || []).find((a: any) => a.name === `harness-session:opencode-tui:${sessionID}`);
const repoView = gh(["repo", "view", repo, "--json", "visibility,defaultBranchRef"]);
let repoVisibility: string | null = null;
try {
  repoVisibility = JSON.parse(repoView.stdout)?.visibility ?? null;
} catch {}
const contents = gh(["api", `repos/${repo}/contents/sessions/${sessionID}`]);
let remoteFiles: string[] = [];
try {
  remoteFiles = (JSON.parse(contents.stdout) as any[]).map((f) => f.name);
} catch {}

// Also inspect local clone maintained by the sidecar if present.
const localRepoDir = path.join(health.dataDir || "", "screenshots-repo", "sessions", sessionID);
const localFiles = fs.existsSync(localRepoDir) ? fs.readdirSync(localRepoDir) : [];

const result = {
  ok:
    Boolean(session) &&
    session.captures >= 3 &&
    session.state === "IDLE" &&
    session.stepCount === 3 &&
    Boolean(automaton) &&
    automaton.currentState === "IDLE" &&
    automaton.stepCount === 3 &&
    repoVisibility === "PRIVATE" &&
    remoteFiles.includes("metadata.json") &&
    remoteFiles.includes("index.md") &&
    remoteFiles.some((f) => f.endsWith(".png")),
  sessionID,
  pluginPath: pluginPath.replace(/\\/g, "/"),
  sidecar: { url: sidecarUrl, health },
  moore: {
    baseUrl: mooreUrl,
    manifest: { schemaVersion: manifest.schemaVersion, objectId: manifest.objectId, primarySubObjectId: manifest.primarySubObjectId },
    automaton: automaton
      ? { automatonId: automaton.automatonId, name: automaton.name, currentState: automaton.currentState, stepCount: automaton.stepCount }
      : null,
  },
  session: status.sessions.find((s: any) => s.sessionID === sessionID),
  remote: { repo, visibility: repoVisibility, repoView: repoView.stdout, files: remoteFiles },
  localFiles,
  stats: status.stats,
};
console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exit(1);
