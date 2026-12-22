#!/usr/bin/env bun
// windows-hide-guard: exempt-test-fixture
/**
 * Hermetic OpenCode v2 verification smoke for Orchestrators & Backlog.
 *
 * Everything happens inside a throwaway temp directory; the real user config/plugin/data dirs are never written.
 * Cases:
 *   1. Stage the release bundle (read-only copy) and run the real installer (`scripts/install-opencode.ts`)
 *      against a temp `--config-dir`, `--data-dir`, and fixture OpenCode SQLite DB.
 *   2. Verify the patched `opencode.jsonc` canonical MCP config + `experimental.mcp_apps`, installed plugin
 *      runtime files, skills, and commands.
 *   3. Import the installed plugin (`<configDir>/plugins/orchestrator-backlog/index.ts`) and exercise `setup()`
 *      against fake `mcp.transform` / `skill.transform` editors; its registered command must match the installer's.
 *   4. Spawn the real installed MCP command (`dist/server.mjs` from the installed bundle) over stdio with the
 *      fixture OpenCode DB and `--surface=opencode`, then verify:
 *        - initialize + 20 tools, all model+app visible
 *        - `open_orchestrator_panel {}` returns fixture `ses_...` sessions/tree
 *        - panel `/api/health`, `/api/panel-url`, auth rejection, and `/api/tool` parity roundtrip
 *        - standalone UI HTML with strict CSP and `panel.json` discovery
 *        - clean EOF exit
 *
 * Usage:
 *   bun verification/verify-opencode.mjs
 *   bun verification/verify-opencode.mjs --keep            # keep the temp sandbox for debugging
 *   bun verification/verify-opencode.mjs --live-panel-url http://127.0.0.1:41735   # optional live health probe
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseJsoncValue } from "../scripts/lib/jsonc-patch.ts";
import {
  createSampleOpencodeFixture,
  ROOT_ID,
  SUB_ORCH_ID,
  CHILD_RUN_ID,
  CHILD_IDLE_ID,
  CHILD_KILLED_ID,
  GRANDCHILD_ID,
} from "../tests/helpers/opencode-fixture.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PANEL_DISCOVERY_FILENAME = "panel.json";
const PANEL_SERVICE_NAME = "orchestrator-backlog-panel";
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
const FIXTURE_SESSION_IDS = [ROOT_ID, SUB_ORCH_ID, CHILD_RUN_ID, CHILD_IDLE_ID, CHILD_KILLED_ID, GRANDCHILD_ID];
const STAGE_ITEMS = [
  "opencode",
  "dist",
  "plugin.json",
  "package.json",
  "README.md",
  "mcp_config.json",
  "assets",
  "bin",
  "rules",
];
const ARGS = process.argv.slice(2);
const KEEP = ARGS.includes("--keep");
const LIVE_PANEL_URL = (() => {
  const idx = ARGS.indexOf("--live-panel-url");
  if (idx === -1) return null;
  const value = ARGS[idx + 1];
  if (!value) throw new Error("--live-panel-url requires a URL");
  return value;
})();
for (let i = 0; i < ARGS.length; i++) {
  const arg = ARGS[i];
  if (arg === "--keep") continue;
  if (arg === "--live-panel-url") {
    i++;
    continue;
  }
  throw new Error(`Unknown argument: ${arg}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
let failures = 0;
function check(name, condition, detail) {
  const pass = Boolean(condition);
  if (!pass) failures++;
  checks.push({ name, pass, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail !== undefined && !pass ? ` — ${detail}` : ""}`);
  return pass;
}

function fetchRaw(url, options = {}) {
  return fetch(url, options);
}

function collectNodeIds(tree) {
  const ids = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (typeof node.conversationId === "string") ids.push(node.conversationId);
    if (Array.isArray(node.children)) for (const child of node.children) visit(child);
  };
  visit(tree?.root ?? tree);
  return ids;
}

function spawnMcp(command, env) {
  const child = spawn(command[0], command.slice(1), {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let buf = "";
  let stderr = "";
  const pending = new Map();
  let exitInfo = null;
  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
      for (const cb of pending.values()) cb({ timeout: true });
      pending.clear();
    });
  });
  child.stdout.on("data", (d) => {
    buf += d.toString("utf8");
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          const cb = pending.get(msg.id);
          pending.delete(msg.id);
          cb(msg);
        }
      } catch {
        // ignore non-JSON stdout
      }
    }
  });
  child.stderr.on("data", (d) => {
    stderr += d.toString("utf8");
  });
  let nextId = 1;
  const call = (method, params, timeoutMs = 25_000) =>
    new Promise((resolve) => {
      if (exitInfo) {
        resolve({ timeout: true });
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ timeout: true });
      }, timeoutMs);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  return {
    child,
    call,
    notify: (method, params) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) })}\n`);
    },
    stderr: () => stderr,
    exited: () => exitPromise,
    exitInfo: () => exitInfo,
  };
}

function stageBundle(dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const item of STAGE_ITEMS) {
    const source = path.join(ROOT, item);
    if (!fs.existsSync(source)) throw new Error(`Missing release item: ${item}`);
    fs.cpSync(source, path.join(dest, item), { recursive: true });
  }
}

async function main() {
  for (const required of ["dist/server.mjs", "dist/panel.html", "dist/app.html", "opencode/index.ts"]) {
    if (!fs.existsSync(path.join(ROOT, required))) {
      throw new Error(`Missing build artifact ${required}. Run \`bun run build\` first.`);
    }
  }

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-opencode-verify-"));
  let mcp = null;
  let sandboxRemoved = false;
  const report = { sandbox, checks, pass: false };
  try {
    console.log(`Sandbox: ${sandbox}`);

    // 1. Fixture DB + staged bundle + real installer.
    const fixtureBase = path.join(sandbox, "fixture");
    const fx = createSampleOpencodeFixture(fixtureBase);
    const bundleDir = path.join(sandbox, "bundle");
    stageBundle(bundleDir);
    const configDir = path.join(sandbox, "config dir");
    const dataDir = path.join(sandbox, "data dir");
    const install = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "install-opencode.ts"),
        "--config-dir",
        configDir,
        "--data-dir",
        dataDir,
        "--opencode-db",
        fx.dbPath,
        "--bun",
        process.execPath,
        "--source-dir",
        bundleDir,
        "--panel-port",
        "0",
      ],
      { cwd: ROOT, encoding: "utf8", env: { ...process.env, DO_NOT_TRACK: "1" } },
    );
    check("installer exits 0", install.status === 0, `status=${install.status} stderr=${(install.stderr || "").trim().slice(0, 400)}`);
    if (install.status !== 0) {
      throw new Error("Installer failed");
    }
    const configPath = path.join(configDir, "opencode.jsonc");
    check("installer writes opencode.jsonc", fs.existsSync(configPath));
    const config = parseJsoncValue(fs.readFileSync(configPath, "utf8"));
    const serverConfig = config?.mcp?.servers?.gobp;
    check("config has mcp.servers.gobp local protocol", serverConfig && serverConfig.type === "local" && serverConfig.protocol === "legacy" && serverConfig.codemode === false && serverConfig.disabled === false);
    const pluginDir = path.join(configDir, "plugins", "orchestrator-backlog");
    const installedServer = path.join(pluginDir, "dist", "server.mjs");
    check(
      "MCP command points at installed dist/server.mjs with opencode surface and fixture db",
      Array.isArray(serverConfig?.command) &&
        serverConfig.command[0] === process.execPath &&
        serverConfig.command[1] === installedServer &&
        serverConfig.command.includes(`--data_dir=${dataDir}`) &&
        serverConfig.command.includes(`--opencode_db=${fx.dbPath}`) &&
        serverConfig.command.includes("--surface=opencode"),
    );
    check("config sets experimental.mcp_apps=true", config?.experimental?.mcp_apps === true);
    check("config sets GOBP_PANEL_PORT=0 for hermetic panel", serverConfig?.environment?.GOBP_PANEL_PORT === "0" && serverConfig?.environment?.DO_NOT_TRACK === "1");
    for (const rel of ["index.ts", "dist/server.mjs", "dist/panel.html", "dist/app.html", "skills/gobp-backlog/SKILL.md", "commands/gobp-backlog.md"]) {
      check(`installed runtime contains ${rel}`, fs.existsSync(path.join(pluginDir, rel)));
    }
    check("installer stages 5 namespaced skills under configDir/skills", ["gobp-backlog", "gobp-reply-agent", "gobp-review-policy", "gobp-stall-recovery", "gobp-target-route"].every((name) => fs.existsSync(path.join(configDir, "skills", name, "SKILL.md"))));
    check("installer stages 5 commands under configDir/commands", ["gobp-backlog.md", "gobp-reply-agent.md", "gobp-review-policy.md", "gobp-stall-recovery.md", "gobp-orchestration.md"].every((name) => fs.existsSync(path.join(configDir, "commands", name))));

    // 2. Plugin load from the installed plugin directory.
    const savedEnv = {};
    for (const key of ["GOBP_BUN", "GOBP_DATA_DIR", "GOBP_OPENCODE_DB"]) {
      savedEnv[key] = process.env[key];
    }
    process.env.GOBP_BUN = process.execPath;
    process.env.GOBP_DATA_DIR = dataDir;
    process.env.GOBP_OPENCODE_DB = fx.dbPath;
    let pluginResult;
    let registeredMcp;
    let registeredSkills = [];
    try {
      const plugin = (await import(`${pathToFileURL(path.join(pluginDir, "index.ts")).href}?t=${Date.now()}`)).default;
      check("installed plugin default export has id + setup", plugin?.id === "orchestrator-backlog" && typeof plugin?.setup === "function");
      check("installed plugin keeps legacy server() shim", typeof plugin?.server === "function");
      await plugin.setup({
        mcp: {
          transform: async (cb) => {
            const entries = new Map();
            await cb({
              get: (name) => entries.get(name),
              set: (name, cfg) => entries.set(name, cfg),
            });
            registeredMcp = entries.get("gobp");
          },
        },
        skill: {
          transform: async (cb) => {
            const entries = new Map();
            await cb({
              get: (name) => entries.get(name),
              add: (cfg) => entries.set(cfg.id, cfg),
            });
            registeredSkills = [...entries.keys()];
          },
        },
      });
    } finally {
      for (const key of Object.keys(savedEnv)) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }
    check("plugin setup registers MCP server gobp when absent", registeredMcp?.type === "local" && registeredMcp?.protocol === "legacy" && registeredMcp?.disabled === false && registeredMcp?.codemode === false);
    check(
      "plugin-registered command matches installer command",
      JSON.stringify(registeredMcp?.command) === JSON.stringify(serverConfig.command),
      `plugin=${JSON.stringify(registeredMcp?.command)} installer=${JSON.stringify(serverConfig.command)}`,
    );
    check("plugin setup registers 5 gobp-* skills", ["gobp-backlog", "gobp-reply-agent", "gobp-review-policy", "gobp-stall-recovery", "gobp-target-route"].every((name) => registeredSkills.includes(name)), `got=${registeredSkills.join(",")}`);

    // 3. Real stdio MCP smoke using the installed command + fixture DB.
    mcp = spawnMcp(serverConfig.command, serverConfig.environment ?? {});
    const init = await mcp.call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "gobp-verify-opencode", version: "1.0.0" },
    });
    check("stdio initialize succeeds", Boolean(init.result?.serverInfo), JSON.stringify(init.error ?? init.timeout ?? null));
    mcp.notify("notifications/initialized");

    const list = await mcp.call("tools/list", {});
    const tools = list.result?.tools ?? [];
    const names = tools.map((t) => t.name).sort();
    check("stdio exposes exactly 20 expected tools", names.length === 20 && JSON.stringify(names) === JSON.stringify([...EXPECTED_TOOLS].sort()), `count=${names.length}`);
    const notModelVisible = tools.filter((t) => !Array.isArray(t?._meta?.ui?.visibility) || !t._meta.ui.visibility.includes("model") || !t._meta.ui.visibility.includes("app")).map((t) => t.name);
    check("all 20 tools are model+app visible on OpenCode surface", notModelVisible.length === 0, `not visible: ${notModelVisible.join(",")}`);

    const panelCall = await mcp.call("tools/call", { name: "open_orchestrator_panel", arguments: {} });
    const pText = String(panelCall.result?.content?.[0]?.text ?? "");
    const pData = panelCall.result?.structuredContent ?? {};
    check("open_orchestrator_panel {} succeeds", !panelCall.error && panelCall.result?.isError !== true, JSON.stringify(panelCall.error ?? panelCall.timeout ?? panelCall.result?.content ?? null).slice(0, 300));
    check("open_orchestrator_panel summary mentions fixture root session", pText.includes(ROOT_ID), pText.slice(0, 200));
    const sessionIds = (pData.sessions ?? []).map((s) => s.sessionId ?? s.id);
    check("open_orchestrator_panel returns all 6 fixture sessions", FIXTURE_SESSION_IDS.every((id) => sessionIds.includes(id)), `ids=${sessionIds.join(",")}`);
    const nodeIds = collectNodeIds(pData.tree);
    check("open_orchestrator_panel tree contains all 6 fixture nodes", FIXTURE_SESSION_IDS.every((id) => nodeIds.includes(id)), `nodes=${nodeIds.join(",")}`);
    check("open_orchestrator_panel exposes panelUrl + panelBaseUrl", typeof pData.panelUrl === "string" && pData.panelUrl.includes("token=") && typeof pData.panelBaseUrl === "string");

    const discoveryPath = path.join(dataDir, PANEL_DISCOVERY_FILENAME);
    check("panel.json discovery written to data dir", fs.existsSync(discoveryPath));
    const discovery = fs.existsSync(discoveryPath) ? JSON.parse(fs.readFileSync(discoveryPath, "utf8")) : null;
    check("panel.json has service, port, token", discovery?.service === PANEL_SERVICE_NAME && typeof discovery?.port === "number" && typeof discovery?.token === "string" && discovery.token.length >= 32);
    if (discovery?.port) {
      const baseUrl = `http://127.0.0.1:${discovery.port}`;
      check("panelBaseUrl matches discovery port", pData.panelBaseUrl === baseUrl, `expected=${pData.panelBaseUrl} actual=${baseUrl}`);

      const health = await fetch(`${baseUrl}/api/health`);
      const healthJson = await health.json().catch(() => ({}));
      check("panel /api/health returns ok + service", health.status === 200 && healthJson.ok === true && healthJson.service === PANEL_SERVICE_NAME);

      const unauth = await fetchRaw(`${baseUrl}/api/tool`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "app_list_sessions", args: {} }),
      });
      check("panel /api/tool rejects missing token with 401", unauth.status === 401);

      const badOrigin = await fetchRaw(`${baseUrl}/api/tool`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${discovery.token}`, Origin: "http://evil.example" },
        body: JSON.stringify({ name: "app_list_sessions", args: {} }),
      });
      check("panel /api/tool rejects foreign Origin with 403", badOrigin.status === 403);

      const panelUrlRes = await fetchRaw(`${baseUrl}/api/panel-url`, {
        headers: { Authorization: `Bearer ${discovery.token}` },
      });
      const panelUrlJson = await panelUrlRes.json().catch(() => ({}));
      check("panel /api/panel-url returns bootstrap url", panelUrlRes.status === 200 && panelUrlJson.bootstrapUrl === pData.panelUrl);

      const listRes = await fetchRaw(`${baseUrl}/api/tool`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${discovery.token}` },
        body: JSON.stringify({ name: "app_list_sessions", args: {} }),
      });
      const listJson = await listRes.json().catch(() => ({}));
      const listedIds = (listJson.structuredContent?.sessions ?? []).map((s) => s.sessionId);
      check("panel /api/tool app_list_sessions roundtrip returns fixture sessions", listRes.status === 200 && listJson.isError !== true && FIXTURE_SESSION_IDS.every((id) => listedIds.includes(id)), `status=${listRes.status} ids=${listedIds.join(",")}`);

      const treeRes = await fetchRaw(`${baseUrl}/api/tool`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-gobp-token": discovery.token },
        body: JSON.stringify({ name: "open_orchestrator_panel", args: {} }),
      });
      const treeJson = await treeRes.json().catch(() => ({}));
      const treeIds = collectNodeIds(treeJson.structuredContent?.tree);
      check("panel /api/tool open_orchestrator_panel parity returns fixture tree", treeRes.status === 200 && FIXTURE_SESSION_IDS.every((id) => treeIds.includes(id)), `status=${treeRes.status} nodes=${treeIds.join(",")}`);

      const htmlRes = await fetchRaw(`${baseUrl}/`);
      const html = await htmlRes.text().catch(() => "");
      const csp = String(htmlRes.headers.get("content-security-policy") ?? "");
      check("panel / serves standalone HTML with strict CSP", htmlRes.status === 200 && csp.includes("default-src 'none'") && csp.includes("connect-src 'self'") && html.includes("/api/tool") && html.includes("/api/health"), `status=${htmlRes.status} csp=${csp}`);
    } else {
      check("panel server reachable", false, "no discovery port");
    }

    // 4. Clean stdio EOF shutdown.
    mcp.child.stdin.end();
    const exit = await Promise.race([mcp.exited(), sleep(8000).then(() => null)]);
    check("stdio server exits 0 on EOF", exit?.code === 0, JSON.stringify(exit ?? "timeout"));
    check("stdio stderr has no fatal error", !mcp.stderr().includes("gobp fatal"), mcp.stderr().slice(-300));
    check("panel discovery removed on shutdown", !fs.existsSync(discoveryPath));

    // 5. Optional live probe (never used for hermetic default).
    if (LIVE_PANEL_URL) {
      try {
        const live = await fetch(`${LIVE_PANEL_URL.replace(/\/$/, "")}/api/health`);
        const liveJson = await live.json().catch(() => ({}));
        check("optional live panel /api/health responds", live.status === 200 && liveJson.service === PANEL_SERVICE_NAME, `status=${live.status}`);
      } catch (error) {
        check("optional live panel /api/health responds", false, String(error));
      }
    }

    report.pass = failures === 0;
  } catch (error) {
    report.fatal = error?.stack ?? String(error);
    console.error(`FATAL: ${report.fatal}`);
  } finally {
    if (mcp && mcp.exitInfo() === null) {
      try {
        mcp.child.stdin.end();
      } catch {
        // ignore
      }
      await Promise.race([mcp.exited(), sleep(1500)]);
      if (mcp.exitInfo() === null) {
        try {
          mcp.child.kill();
        } catch {
          // ignore
        }
      }
    }
    if (!KEEP) {
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          fs.rmSync(sandbox, { recursive: true, force: true });
          sandboxRemoved = true;
          break;
        } catch {
          await sleep(250);
        }
      }
    } else {
      console.log(`Kept sandbox: ${sandbox}`);
    }
  }
  report.sandboxRemoved = sandboxRemoved;
  console.log(
    JSON.stringify(
      {
        pass: report.pass,
        checks: checks.length,
        failed: failures,
        sandboxRemoved: report.sandboxRemoved,
        ...(report.fatal ? { fatal: report.fatal } : {}),
      },
      null,
      2,
    ),
  );
  process.exit(report.pass ? 0 : 1);
}

main().catch((error) => {
  console.error(error?.stack ?? String(error));
  process.exit(1);
});
