#!/usr/bin/env bun
// windows-hide-guard: exempt-test-fixture
/**
 * Isolated pre-deploy verification for the Orchestrators & Backlog plugin.
 *
 * Everything runs inside a throwaway %TEMP% directory; host config/plugin folders are only
 * fingerprinted (never written). Cases:
 *   1. Stage the exact release bundle (plugin.json, mcp_config.json, README.md, assets, bin, dist, rules, skills).
 *   2. Direct stdio JSON-RPC through the real launcher (powershell -> bin/gobp-launcher.ps1 -> bun dist/server.mjs)
 *      with corrupt backlog.json / review-settings.json in an isolated PLUGIN_DATA directory.
 *   3. Separate `agy acp --disable-telemetry --process-per-session` instance with the bundle installed as a
 *      workspace plugin (.agents/plugins/<plugin>) and one trivial prompt, confirming whether the MCP server starts.
 *
 * Usage:
 *   bun verification/verify-isolated.mjs                 # stdio + ACP
 *   bun verification/verify-isolated.mjs --no-acp        # stdio only
 *   bun verification/verify-isolated.mjs --stage <dir>   # also copy the release bundle to <dir>/<plugin>
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PLUGIN = "orchestrator-backlog";
const RUNTIME_ITEMS = ["plugin.json", "mcp_config.json", "README.md", "assets", "bin", "dist", "rules", "skills"];
const EXPECTED_TOOLS = [
  "open_orchestrator_panel",
  "open_agents_panel",
  "open_backlog_panel",
  "open_review_policy_panel",
  "open_stalled_agents_panel",
  "app_resolve_recipient",
  "app_detect_stalls",
  "app_build_stall_recovery_plan",
  "app_get_review_settings",
  "app_list_sessions",
  "app_get_session_tree",
  "app_get_agent_proof",
  "app_list_backlog",
  "app_upsert_backlog_item",
  "app_delete_backlog_item",
  "app_reorder_backlog",
  "app_export_backlog",
  "app_import_backlog",
  "app_upsert_review_settings",
  "app_delete_review_settings",
];
const AUX_TITLES = {
  open_agents_panel: "Agents",
  open_backlog_panel: "Backlog",
  open_review_policy_panel: "Review Policy",
  open_stalled_agents_panel: "Stalled Agents",
};
const HOME = os.homedir();
const CONFIG_JSON = path.join(HOME, ".gemini", "config", "config.json");
const WATCH_PATHS = [CONFIG_JSON, path.join(HOME, ".gemini", "config", "plugins"), path.join(HOME, "Projects", "OMDEV", ".agents", "plugins")];
const ARGS = process.argv.slice(2);
const NO_ACP = ARGS.includes("--no-acp");
const STAGE_DIR = (() => {
  const i = ARGS.indexOf("--stage");
  return i >= 0 ? ARGS[i + 1] : null;
})();
const REPORT_PATH = path.join(HERE, "report-isolated.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

function walkSignature(p) {
  const out = [];
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return { exists: false, files: 0, sha: null };
  }
  if (st.isFile()) return { exists: true, files: 1, sha: `${st.size}:${st.mtimeMs}` };
  const stack = [p];
  while (stack.length) {
    const d = stack.pop();
    let ents = [];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) stack.push(f);
      else {
        try {
          const s = fs.statSync(f);
          out.push(`${path.relative(p, f)}|${s.size}|${s.mtimeMs}`);
        } catch {}
      }
    }
  }
  out.sort();
  return { exists: true, files: out.length, sha: crypto.createHash("sha256").update(out.join("\n")).digest("hex") };
}

function hostSnapshot() {
  return Object.fromEntries(WATCH_PATHS.map((p) => [p, walkSignature(p)]));
}

function hostDiff(before, after) {
  return {
    configJsonTouched: before[CONFIG_JSON]?.sha !== after[CONFIG_JSON]?.sha,
    changed: WATCH_PATHS.filter((p) => before[p]?.sha !== after[p]?.sha),
  };
}

function stageBundle(dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const item of RUNTIME_ITEMS) {
    fs.cpSync(path.join(ROOT, item), path.join(dest, item), { recursive: true });
  }
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else files.push(path.relative(dest, f).replace(/\\/g, "/"));
    }
  };
  walk(dest);
  files.sort();
  return {
    dest,
    files,
    bytes: files.reduce((n, f) => n + fs.statSync(path.join(dest, f)).size, 0),
    appHtmlBytes: fs.statSync(path.join(dest, "dist", "app.html")).size,
    appHtmlSha256: sha256File(path.join(dest, "dist", "app.html")),
    serverMjsBytes: fs.statSync(path.join(dest, "dist", "server.mjs")).size,
    serverMjsSha256: sha256File(path.join(dest, "dist", "server.mjs")),
    pluginJson: JSON.parse(fs.readFileSync(path.join(dest, "plugin.json"), "utf8")),
    mcpConfig: JSON.parse(fs.readFileSync(path.join(dest, "mcp_config.json"), "utf8")),
    hasNodeModules: files.some((f) => f.startsWith("node_modules/")),
    hasGit: files.some((f) => f.startsWith(".git/")),
  };
}

function sandboxProcs(needle) {
  const cmd =
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('bun.exe','powershell.exe','node.exe','agy.exe') } | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress";
  const raw = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
  if (!raw) return [];
  const arr = [].concat(JSON.parse(raw));
  const lower = needle.toLowerCase();
  return arr
    .filter((p) => typeof p.CommandLine === "string" && p.CommandLine.toLowerCase().includes(lower))
    .map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, name: p.Name, cmd: String(p.CommandLine).slice(0, 240) }));
}

function agyExe() {
  const shim = path.join(HOME, ".local", "bin", "agy.cmd");
  try {
    const txt = fs.readFileSync(shim, "utf8");
    const m = /"([^"]+agy\.exe)"/i.exec(txt);
    if (m) return m[1].replace(/%([^%]+)%/g, (_, k) => process.env[k] ?? `%${k}%`);
  } catch {}
  return null;
}

// ---------------------------------------------------------------------------
// Case 1: real launcher over stdio with corrupt plugin data
// ---------------------------------------------------------------------------
async function runStdioCase(root, bundleDir) {
  const dataDir = path.join(root, "data dir & corrupt");
  fs.mkdirSync(dataDir, { recursive: true });
  const corruptBacklogText = '{"schemaVersion":1,"items":[{"__proto__":{"x":1}} ,,, truncated';
  const corruptPolicyText = "\u0000\u0001not json at all";
  fs.writeFileSync(path.join(dataDir, "backlog.json"), corruptBacklogText);
  fs.writeFileSync(path.join(dataDir, "review-settings.json"), corruptPolicyText);
  const fakeHome = path.join(root, "home");
  fs.mkdirSync(fakeHome, { recursive: true });
  const env = { ...process.env, USERPROFILE: fakeHome, HOME: fakeHome, DO_NOT_TRACK: "1" };
  for (const k of Object.keys(env)) if (k.startsWith("ANTIGRAVITY_")) delete env[k];

  const t0 = Date.now();
  const proc = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      path.join(bundleDir, "bin", "gobp-launcher.ps1"),
      "-DataDir",
      dataDir,
    ],
    { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  let buf = "";
  let stderr = "";
  const pending = new Map();
  let exitInfo = null;
  proc.stdout.on("data", (d) => {
    buf += d.toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const m = JSON.parse(line);
        if (m.id != null && pending.has(m.id)) {
          pending.get(m.id)(m);
          pending.delete(m.id);
        }
      } catch {}
    }
  });
  proc.stderr.on("data", (d) => {
    stderr += d.toString("utf8");
  });
  proc.on("exit", (code, signal) => {
    exitInfo = { code, signal };
  });
  let nextId = 1;
  const call = (method, params, timeout = 25_000) =>
    new Promise((resolve) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ timeout: true });
      }, timeout);
      pending.set(id, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  const out = {};
  const init = await call("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "gobp-isolated-verifier", version: "1.0.0" },
  });
  out.initializeOk = Boolean(init.result);
  out.serverInfo = init.result?.serverInfo ?? null;
  out.initMs = Date.now() - t0;
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  const list = await call("tools/list", {});
  const tools = list.result?.tools ?? [];
  const names = tools.map((t) => t.name);
  out.tools = {
    count: names.length,
    missing: EXPECTED_TOOLS.filter((t) => !names.includes(t)),
    unexpected: names.filter((t) => !EXPECTED_TOOLS.includes(t)),
  };
  out.entrypoints = {};
  for (const [toolName, expectedTitle] of Object.entries(AUX_TITLES)) {
    const tool = tools.find((t) => t.name === toolName);
    const ep = tool?._meta?.["com.google.antigravity/ui"]?.entrypoints?.[0] ?? null;
    const resourceUri = tool?._meta?.ui?.resourceUri ?? tool?._meta?.["ui/resourceUri"] ?? null;
    out.entrypoints[toolName] = {
      resourceUri,
      type: ep?.type ?? null,
      title: ep?.title ?? null,
      hideFloatingComposer: ep?.hideFloatingComposer === true,
      ok: resourceUri === "ui://orchestrator-backlog/app.html" && ep?.type === "aux_pane" && ep?.title === expectedTitle && ep?.hideFloatingComposer === true,
    };
  }
  {
    const tool = tools.find((t) => t.name === "open_orchestrator_panel");
    const eps = tool?._meta?.["com.google.antigravity/ui"]?.entrypoints ?? [];
    const globalEp = eps.find((e) => e.type === "global") ?? null;
    const resourceUri = tool?._meta?.ui?.resourceUri ?? tool?._meta?.["ui/resourceUri"] ?? null;
    out.entrypoints.open_orchestrator_panel = {
      resourceUri,
      type: globalEp?.type ?? null,
      title: globalEp?.title ?? null,
      ok: resourceUri === "ui://orchestrator-backlog/app.html" && globalEp?.type === "global" && globalEp?.title === "Orchestrators & Backlog",
    };
  }

  const res = await call("resources/read", { uri: "ui://orchestrator-backlog/app.html" });
  const c = res.result?.contents?.[0];
  const csp = c?._meta?.ui?.csp ?? null;
  out.uiResource = {
    mimeType: c?.mimeType ?? null,
    bytes: c?.text?.length ?? 0,
    under1MiB: (c?.text?.length ?? 0) > 0 && (c?.text?.length ?? 0) < 1024 * 1024,
    prefersBorder: c?._meta?.ui?.prefersBorder ?? null,
    csp,
    cspEmpty: Boolean(csp) && ["connectDomains", "resourceDomains", "frameDomains", "baseUriDomains"].every((k) => (csp[k] ?? []).length === 0),
  };

  const backlog = await call("tools/call", { name: "app_list_backlog", arguments: {} });
  out.corruptBacklog = {
    isError: Boolean(backlog.result?.isError || backlog.error),
    text: JSON.stringify(backlog.result?.content ?? backlog.error ?? null).slice(0, 220),
  };
  const policy = await call("tools/call", { name: "app_get_review_settings", arguments: {} });
  out.corruptPolicy = {
    isError: Boolean(policy.result?.isError || policy.error),
    text: JSON.stringify(policy.result?.content ?? policy.error ?? null).slice(0, 220),
  };
  for (const [label, name, args] of [
    ["openAgentsEmpty", "open_agents_panel", {}],
    ["openBacklogEmpty", "open_backlog_panel", {}],
    ["openReviewPolicyEmpty", "open_review_policy_panel", {}],
    ["openStalledEmpty", "open_stalled_agents_panel", {}],
  ]) {
    const r = await call("tools/call", { name, arguments: args });
    out[label] = {
      responded: !r.timeout,
      isError: Boolean(r.result?.isError || r.error),
      bytes: JSON.stringify(r.result ?? r.error ?? {}).length,
      preview: JSON.stringify(r.result?.content ?? r.error ?? null).slice(0, 160),
    };
  }
  const badUuid = await call("tools/call", { name: "open_agents_panel", arguments: { sessionId: "not-a-uuid" } });
  out.invalidSessionId = {
    isError: Boolean(badUuid.result?.isError || badUuid.error),
    text: JSON.stringify(badUuid.result?.content ?? badUuid.error ?? null).slice(0, 200),
  };

  out.serverAliveAfterCorruptReads = exitInfo === null;
  out.corruptFilesUntouched =
    fs.readFileSync(path.join(dataDir, "backlog.json"), "utf8") === corruptBacklogText &&
    fs.readFileSync(path.join(dataDir, "review-settings.json"), "utf8") === corruptPolicyText;

  const tEof = Date.now();
  proc.stdin.end();
  while (!exitInfo && Date.now() - tEof < 10_000) await sleep(100);
  out.eofExit = { exit: exitInfo, ms: Date.now() - tEof };
  if (!exitInfo) {
    try {
      proc.kill();
    } catch {}
  }
  await sleep(1200);
  out.orphans = sandboxProcs(root);
  for (const o of out.orphans) {
    try {
      process.kill(o.pid);
    } catch {}
  }
  out.stderrTail = stderr
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-5)
    .map((l) => l.slice(0, 240));
  out.pass =
    out.initializeOk &&
    out.tools.count === EXPECTED_TOOLS.length &&
    out.tools.missing.length === 0 &&
    Object.values(out.entrypoints).every((e) => e.ok) &&
    out.uiResource.mimeType === "text/html;profile=mcp-app" &&
    out.uiResource.under1MiB &&
    out.uiResource.prefersBorder === false &&
    out.uiResource.cspEmpty &&
    out.corruptBacklog.isError &&
    out.corruptPolicy.isError &&
    out.serverAliveAfterCorruptReads &&
    out.corruptFilesUntouched &&
    out.eofExit.exit?.code === 0 &&
    out.orphans.length === 0;
  return out;
}

// ---------------------------------------------------------------------------
// Case 2: separate `agy acp` instance with the bundle as a workspace plugin
// ---------------------------------------------------------------------------
async function runAcpCase(root, bundleDir) {
  const ws = path.join(root, "workspace");
  const pluginDir = path.join(ws, ".agents", "plugins", PLUGIN);
  fs.mkdirSync(pluginDir, { recursive: true });
  for (const item of RUNTIME_ITEMS) {
    fs.cpSync(path.join(bundleDir, item), path.join(pluginDir, item), { recursive: true });
  }
  const exe = agyExe();
  const out = { agyExe: exe, workspace: ws };
  if (!exe || !fs.existsSync(exe)) {
    out.skipped = "agy.exe not found";
    return out;
  }
  const logFile = path.join(root, "agy.log");
  const env = { ...process.env, DO_NOT_TRACK: "1" };
  for (const k of Object.keys(env)) if (k.startsWith("ANTIGRAVITY_")) delete env[k];
  const t0 = Date.now();
  const proc = spawn(exe, ["acp", "--disable-telemetry", "--process-per-session", "--log-file", logFile], {
    cwd: ws,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  out.agyPid = proc.pid;
  let buf = "";
  let stderr = "";
  const pending = new Map();
  const notifications = [];
  let exitInfo = null;
  proc.stdout.on("data", (d) => {
    buf += d.toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const m = JSON.parse(line);
        if (m.id != null && pending.has(m.id)) {
          pending.get(m.id)(m);
          pending.delete(m.id);
        } else if (m.method) {
          notifications.push({ method: m.method, params: m.params });
        }
      } catch {}
    }
  });
  proc.stderr.on("data", (d) => {
    stderr += d.toString("utf8");
  });
  proc.on("exit", (code, signal) => {
    exitInfo = { code, signal, ms: Date.now() - t0 };
  });
  let id = 1;
  const call = (method, params, timeout = 60_000) =>
    new Promise((resolve) => {
      const my = id++;
      const timer = setTimeout(() => {
        pending.delete(my);
        resolve({ timeout: true });
      }, timeout);
      pending.set(my, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: my, method, params }) + "\n");
    });

  const init = await call("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  });
  out.initialize = { ok: Boolean(init.result), ms: Date.now() - t0, agentInfo: init.result?.agentInfo ?? null, error: init.error ?? (init.timeout ? "timeout" : null) };
  const sess = await call("session/new", { cwd: ws, mcpServers: [] });
  out.sessionNew = { ok: Boolean(sess.result), ms: Date.now() - t0, hasSessionId: Boolean(sess.result?.sessionId), error: sess.error ?? (sess.timeout ? "timeout" : null) };

  // Poll for the plugin's MCP server (bun dist/server.mjs or the PowerShell launcher referencing this sandbox).
  const mcpProcs = () => {
    const all = sandboxProcs(root);
    return all.filter((p) => !/language_server/i.test(p.name) && (p.name === "bun.exe" || /server\.mjs/i.test(p.cmd) || /gobp-launcher/i.test(p.cmd) || p.name === "powershell.exe"));
  };
  const waitForMcp = async (ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline && !exitInfo) {
      const hits = mcpProcs();
      if (hits.some((p) => p.name === "bun.exe" && /server\.mjs/i.test(p.cmd))) return { started: true, hits };
      await sleep(1200);
    }
    return { started: false, hits: mcpProcs() };
  };

  // Send one trivial prompt (activates plugin loading in the workspace session).
  let prompt = null;
  if (sess.result?.sessionId && !exitInfo) {
    const sessionId = sess.result.sessionId;
    const promptPromise = call("session/prompt", { sessionId, prompt: [{ type: "text", text: "Reply with OK only. Do not call any tools." }] }, 120_000);
    // Poll while the prompt is in flight.
    const deadline = Date.now() + 90_000;
    let started = false;
    while (Date.now() < deadline) {
      const hits = mcpProcs();
      if (hits.some((p) => p.name === "bun.exe" && /server\.mjs/i.test(p.cmd))) {
        started = true;
        break;
      }
      const settled = await Promise.race([promptPromise.then(() => true), sleep(1200).then(() => false)]);
      if (settled) break;
    }
    const pres = await promptPromise;
    const after = await waitForMcp(started ? 2500 : 4000);
    prompt = {
      responded: !pres.timeout,
      stopReason: pres.result?.stopReason ?? null,
      error: pres.error ?? (pres.timeout ? "timeout" : null),
      ms: Date.now() - t0,
      mcpStarted: started || after.started,
      mcpProcesses: (after.hits.length ? after.hits : mcpProcs()).map((p) => ({ name: p.name, pid: p.pid, cmd: p.cmd })),
      agentText: notifications
        .filter((n) => n.method === "session/update")
        .flatMap((n) => {
          const u = n.params?.update ?? n.params;
          return u?.sessionUpdate === "agent_message_chunk" && u?.content?.type === "text" ? [u.content.text] : [];
        })
        .join("")
        .slice(0, 200),
    };
  } else {
    prompt = { responded: false, error: "no session id or agy exited", mcpStarted: false, mcpProcesses: [] };
  }
  out.prompt = prompt;
  out.agyAliveAfterPrompt = exitInfo === null;

  // Shutdown: close stdin (ACP client disconnect).
  const tStop = Date.now();
  try {
    proc.stdin.end();
  } catch {}
  while (!exitInfo && Date.now() - tStop < 20_000) await sleep(200);
  out.shutdown = { graceful: Boolean(exitInfo), exit: exitInfo, waitMs: Date.now() - tStop };
  if (!exitInfo) {
    try {
      execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"]);
    } catch {}
    await sleep(1500);
  }
  await sleep(2500);
  const orphans = sandboxProcs(root).filter((p) => p.pid !== proc.pid);
  out.orphansAfterShutdown = orphans.map((p) => ({ name: p.name, pid: p.pid }));
  for (const o of orphans) {
    try {
      process.kill(o.pid);
    } catch {}
  }

  let log = "";
  try {
    log = fs.readFileSync(logFile, "utf8");
  } catch {}
  const lines = log.split(/\r?\n/);
  out.log = {
    bytes: log.length,
    panics: lines.filter((l) => /panic|fatal|F\d{4} /i.test(l)).slice(0, 8).map((l) => l.slice(0, 260)),
    pluginMentions: lines.filter((l) => l.includes(PLUGIN) || l.includes("gobp") || /mcp/i.test(l)).slice(0, 16).map((l) => l.slice(0, 240)),
  };
  try {
    fs.copyFileSync(logFile, path.join(HERE, "report-isolated-acp.log"));
  } catch {}
  out.stderrTail = stderr
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-6)
    .map((l) => l.slice(0, 260));
  out.notificationMethods = [...new Set(notifications.map((n) => n.method))].slice(0, 20);
  out.pass = out.initialize.ok && out.sessionNew.ok && out.shutdown.graceful && out.shutdown.exit?.code === 0 && out.orphansAfterShutdown.length === 0 && out.log.panics.length === 0;
  return out;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const report = {
  startedAt: new Date().toISOString(),
  repoHead: execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(),
  repoBranch: execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(),
  bundle: null,
  staged: null,
  host: {},
  stdio: null,
  acp: null,
  pass: false,
  notes: [],
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-isolated-"));
report.sandboxRoot = root;
const before = hostSnapshot();
report.host.before = Object.fromEntries(Object.entries(before).map(([k, v]) => [k, { exists: v.exists, files: v.files, sha: v.sha }]));

try {
  const bundleDir = path.join(root, "bundle", PLUGIN);
  report.bundle = stageBundle(bundleDir);
  if (STAGE_DIR) {
    const dest = path.join(path.resolve(STAGE_DIR), PLUGIN);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(bundleDir, dest, { recursive: true });
    report.staged = { dest, files: walkSignature(dest).files, bytes: report.bundle.bytes };
  }
  report.stdio = await runStdioCase(path.join(root, "stdio"), bundleDir);
  if (!NO_ACP) {
    report.acp = await runAcpCase(path.join(root, "acp"), bundleDir);
  } else {
    report.acp = { skipped: "--no-acp" };
  }
} catch (e) {
  report.fatal = e?.stack ?? String(e);
}

const after = hostSnapshot();
report.host.after = Object.fromEntries(Object.entries(after).map(([k, v]) => [k, { exists: v.exists, files: v.files, sha: v.sha }]));
report.host.diff = hostDiff(before, after);

for (let i = 0; i < 5; i++) {
  try {
    fs.rmSync(root, { recursive: true, force: true });
    break;
  } catch {
    await sleep(1000);
  }
}
report.sandboxRemoved = !fs.existsSync(root);
report.finishedAt = new Date().toISOString();
const acpOk = report.acp?.skipped ? true : Boolean(report.acp?.pass);
report.pass = Boolean(
  report.stdio?.pass && acpOk && !report.host.diff.configJsonTouched && report.host.diff.changed.length === 0 && report.bundle && !report.bundle.hasNodeModules && !report.bundle.hasGit,
);
fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
console.log(
  JSON.stringify(
    {
      pass: report.pass,
      repoHead: report.repoHead,
      bundle: report.bundle && {
        files: report.bundle.files.length,
        bytes: report.bundle.bytes,
        appHtmlBytes: report.bundle.appHtmlBytes,
        serverMjsBytes: report.bundle.serverMjsBytes,
        pluginVersion: report.bundle.pluginJson?.version,
        hasNodeModules: report.bundle.hasNodeModules,
      },
      staged: report.staged,
      stdioPass: report.stdio?.pass,
      stdio: report.stdio && {
        serverInfo: report.stdio.serverInfo,
        tools: report.stdio.tools,
        entrypoints: report.stdio.entrypoints,
        uiResource: report.stdio.uiResource && { mimeType: report.stdio.uiResource.mimeType, bytes: report.stdio.uiResource.bytes, prefersBorder: report.stdio.uiResource.prefersBorder, cspEmpty: report.stdio.uiResource.cspEmpty },
        corruptBacklog: report.stdio.corruptBacklog,
        corruptPolicy: report.stdio.corruptPolicy,
        openAgentsEmpty: report.stdio.openAgentsEmpty,
        invalidSessionId: report.stdio.invalidSessionId,
        eofExit: report.stdio.eofExit,
        orphans: report.stdio.orphans,
      },
      acp: report.acp && {
        skipped: report.acp.skipped,
        pass: report.acp.pass,
        initialize: report.acp.initialize,
        sessionNew: report.acp.sessionNew,
        prompt: report.acp.prompt && { responded: report.acp.prompt.responded, stopReason: report.acp.prompt.stopReason, error: report.acp.prompt.error, mcpStarted: report.acp.prompt.mcpStarted, agentText: report.acp.prompt.agentText },
        shutdown: report.acp.shutdown,
        orphans: report.acp.orphansAfterShutdown,
        logMentions: report.acp.log?.pluginMentions?.slice(0, 6),
        panics: report.acp.log?.panics,
      },
      hostDiff: report.host.diff,
      sandboxRemoved: report.sandboxRemoved,
      fatal: report.fatal,
      report: REPORT_PATH,
    },
    null,
    2,
  ),
);
process.exit(report.pass ? 0 : 1);
