#!/usr/bin/env bun
/**
 * tests/e2e/lib/e2e-harness.mjs
 *
 * Shared hermetic server & Playwright browser harness for combinatorial E2E and showcase capture.
 * - Zero PinchTab, zero external network (`DO_NOT_TRACK=1` + fail-closed route guard).
 * - Boots isolated `debugger-service` + `orchestrators-backlog` panel server on 127.0.0.1:0.
 * - Isolates HOME / XDG / sqlite / fixture DB inside an ephemeral `mkdtempSync` sandbox wiped on exit
 *   and on SIGINT (130) / SIGTERM (143), closing any active Playwright browser handle cleanly.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const activeBrowsers = new Set();

function isWsl() {
  if (process.platform !== "linux") return false;
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
}

export async function loadPlaywrightCore() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_CORE_PATH) {
    candidates.push(process.env.PLAYWRIGHT_CORE_PATH);
  }
  candidates.push("playwright-core");
  const homeCached = join(
    os.homedir(),
    ".cache",
    "omo-qa-tools",
    "node_modules",
    "playwright-core",
    "index.mjs",
  );
  if (existsSync(homeCached)) {
    candidates.push(homeCached);
  }

  let lastErr = null;
  for (const cand of candidates) {
    try {
      const spec =
        cand === "playwright-core"
          ? cand
          : cand.startsWith("file://")
          ? cand
          : pathToFileURL(cand).href;
      const mod = await import(spec);
      const chromium = mod.chromium ?? mod.default?.chromium;
      if (chromium) {
        return { chromium, source: cand };
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Unable to load playwright-core from [${candidates.join(", ")}]: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

export function resolveChromeExecutable() {
  const envPath = process.env.PW_EXECUTABLE_PATH;
  if (envPath && existsSync(envPath)) return envPath;
  for (const p of ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

export function isPermittedBrowserUrl(rawUrl, resourceType = "other") {
  if (!rawUrl) return false;
  if (rawUrl === "about:blank") return true;
  if (rawUrl.startsWith("data:") || rawUrl.startsWith("blob:")) {
    // Reject data:/blob: on top-level/frame document navigations; permit subresources (img/font/media)
    return resourceType !== "document";
  }
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

export async function installLoopbackRouteGuard(context) {
  const blockedExternal = [];
  await context.route("**/*", (route) => {
    const req = route.request();
    const url = req.url();
    if (isPermittedBrowserUrl(url, req.resourceType())) {
      return route.continue();
    }
    blockedExternal.push(`${req.resourceType()}:${url}`);
    return route.abort("blockedbyclient");
  });
  return blockedExternal;
}

export async function launchIsolatedBrowser() {
  const { chromium, source } = await loadPlaywrightCore();
  const executablePath = resolveChromeExecutable();
  const needsNoSandbox =
    process.env.CI === "true" ||
    (typeof process.getuid === "function" && process.getuid() === 0) ||
    isWsl();

  const args = [
    ...(needsNoSandbox ? ["--no-sandbox", "--disable-setuid-sandbox"] : []),
    "--disable-dev-shm-usage",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-domain-reliability",
    "--disable-breakpad",
    "--disable-crash-reporter",
    "--no-pings",
    "--disable-default-apps",
    "--disable-sync",
    "--disable-client-side-phishing-detection",
    "--metrics-recording-only",
    "--no-first-run",
  ];

  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    env: { ...process.env, DO_NOT_TRACK: "1" },
    args,
  });

  activeBrowsers.add(browser);
  const origClose = browser.close.bind(browser);
  browser.close = async () => {
    activeBrowsers.delete(browser);
    return origClose();
  };

  return { browser, executablePath: executablePath || "playwright-bundled", playwrightSource: source };
}

export async function startIsolatedServers(targetRepoInput) {
  const targetRepo = resolve(targetRepoInput);
  const sandboxRoot = mkdtempSync(join(os.tmpdir(), "moore-e2e-sandbox-"));
  const prevEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    DO_NOT_TRACK: process.env.DO_NOT_TRACK,
  };

  const fakeHome = join(sandboxRoot, "home");
  const dbgDir = join(sandboxRoot, "debugger-data");
  const obDataDir = join(sandboxRoot, "ob-data");
  const obFixtureDir = join(sandboxRoot, "ob-fixture");
  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(dbgDir, { recursive: true });
  mkdirSync(obDataDir, { recursive: true });
  mkdirSync(obFixtureDir, { recursive: true });

  process.env.HOME = fakeHome;
  process.env.USERPROFILE = fakeHome;
  process.env.XDG_CONFIG_HOME = join(fakeHome, ".config");
  process.env.XDG_DATA_HOME = join(fakeHome, ".local", "share");
  process.env.DO_NOT_TRACK = "1";

  let dbgServer = null;
  let panelHandle = null;
  let cleaned = false;

  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    for (const b of [...activeBrowsers]) {
      try {
        await b.close();
      } catch {}
    }
    try {
      if (panelHandle) await panelHandle.close();
    } catch {}
    try {
      if (dbgServer) dbgServer.stop();
    } catch {}
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      rmSync(sandboxRoot, { recursive: true, force: true });
    } catch {}
  };

  const onSigint = () => {
    void cleanup().finally(() => process.exit(130));
  };
  const onSigterm = () => {
    void cleanup().finally(() => process.exit(143));
  };
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  try {
    const dbgServerPath = join(targetRepo, "packages", "debugger", "debugger-service", "server.ts");
    const obRoot = join(targetRepo, "packages", "orchestrators-backlog");
    const obServerPath = join(obRoot, "src", "server.ts");
    const obPanelServerPath = join(obRoot, "src", "panel-server.ts");
    const obFixturePath = join(obRoot, "tests", "helpers", "opencode-fixture.ts");

    const { startDebuggerServer } = await import(pathToFileURL(dbgServerPath).href);
    const { createGobpServer } = await import(pathToFileURL(obServerPath).href);
    const { startPanelServer } = await import(pathToFileURL(obPanelServerPath).href);
    const { createSampleOpencodeFixture } = await import(pathToFileURL(obFixturePath).href);

    dbgServer = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(targetRepo, "packages", "debugger"),
      dbPath: join(dbgDir, "debugger-e2e.sqlite"),
      gobpDataDir: obDataDir,
    });

    const fixture = createSampleOpencodeFixture(obFixtureDir);
    const gobp = createGobpServer({
      dataDir: obDataDir,
      opencodeDbPath: fixture.dbPath,
      sessionSource: "opencode",
      surface: "opencode",
      allowedRoots: [sandboxRoot, obRoot],
    });

    // Seed isolated backlog items so Backlog tab renders rich realistic items
    await gobp.callTool("app_upsert_backlog_item", {
      title: "Verify Moore Machine B transition table determinism",
      body: "Ensure Q4 -> Q2 on 0/1 and Q2 output 1 remain exact across stepping and time-travel.",
      kind: "prompt",
      priority: "P1",
      status: "draft",
      recipientMode: "general",
      tags: ["moore", "ci"],
    });
    await gobp.callTool("app_upsert_backlog_item", {
      title: "Audit sub-orchestrator C4 depth drilldown",
      body: "Inspect depth-2 subagent proof and confirm zero stalled nodes in active tree.",
      kind: "note",
      priority: "P0",
      status: "held",
      recipientMode: "general",
      tags: ["c4", "review"],
    });

    const panelHtmlCandidates = [
      join(obRoot, "dist", "panel.html"),
      join(obRoot, "dist", "app.html"),
    ];
    const panelHtmlPath = panelHtmlCandidates.find((p) => existsSync(p));
    if (!panelHtmlPath) {
      throw new Error(`Missing built panel HTML under ${join(obRoot, "dist")} (run bun run build first)`);
    }

    panelHandle = await startPanelServer({
      dataDir: obDataDir,
      callTool: (name, args) => gobp.callTool(name, args),
      panelHtmlPath,
      host: "127.0.0.1",
      port: 0,
      guiBridgeDirs: [],
    });

    return {
      targetRepo,
      sandboxRoot,
      debuggerUrl: dbgServer.url,
      debuggerPort: dbgServer.port,
      debuggerToken: dbgServer.token,
      debuggerTokenFile: dbgServer.tokenFile,
      debuggerCookie: dbgServer.sessionCookie,
      panelUrl: panelHandle.info.url,
      panelBootstrapUrl: panelHandle.info.bootstrapUrl,
      panelToken: panelHandle.info.token,
      panelPort: panelHandle.info.port,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
