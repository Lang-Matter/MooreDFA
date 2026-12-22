#!/usr/bin/env bun
/**
 * tests/e2e/capture-showcase.mjs
 *
 * Reusable Retina @2x PNG + .webm/.mp4/.gif showcase capture script for Moore Automaton
 * Debugger Cockpit and Orchestrators & Backlog panel.
 *
 * Usage:
 *   bun tests/e2e/capture-showcase.mjs \
 *     --tag before|after \
 *     --out-shots <dir> \
 *     --out-videos <dir> \
 *     --target-repo <dir> \
 *     [--flow all|cockpit|c4-drilldown|backlog]
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  installLoopbackRouteGuard,
  launchIsolatedBrowser,
  startIsolatedServers,
} from "./lib/e2e-harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = resolve(HERE, "..", "..");
let showcaseAuthHeader = {};

function parseArgs(argv) {
  const opts = {
    tag: "before",
    outShots: join(DEFAULT_REPO, "artifacts", "showcase", "shots"),
    outVideos: join(DEFAULT_REPO, "artifacts", "showcase", "videos"),
    targetRepo: DEFAULT_REPO,
    flow: "all",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--tag") opts.tag = argv[++i] || "before";
    else if (a === "--out-shots") opts.outShots = argv[++i] || opts.outShots;
    else if (a === "--out-videos") opts.outVideos = argv[++i] || opts.outVideos;
    else if (a === "--target-repo") opts.targetRepo = resolve(argv[++i] || DEFAULT_REPO);
    else if (a === "--flow") opts.flow = argv[++i] || "all";
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: bun tests/e2e/capture-showcase.mjs --tag before|after --out-shots <dir> --out-videos <dir> --target-repo <dir> [--flow all|cockpit|c4-drilldown|backlog]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!["before", "after"].includes(opts.tag)) {
    throw new Error(`Invalid --tag "${opts.tag}" (expected before or after)`);
  }
  if (!["all", "cockpit", "c4-drilldown", "backlog", "badge-letters"].includes(opts.flow)) {
    throw new Error(`Invalid --flow "${opts.flow}"`);
  }
  return opts;
}

function findFfmpeg() {
  for (const cand of ["/usr/bin/ffmpeg", "ffmpeg"]) {
    const r = spawnSync(cand, ["-version"], { encoding: "utf8", windowsHide: true });
    if (r.status === 0) return cand;
  }
  return null;
}

function transcodeMedia(ffmpegBin, webmPath, mp4Path, gifPath) {
  const outputs = { webm: webmPath, mp4: null, gif: null };
  if (!ffmpegBin || !existsSync(webmPath)) return outputs;

  const mp4Res = spawnSync(
    ffmpegBin,
    [
      "-y",
      "-i",
      webmPath,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-preset",
      "fast",
      "-crf",
      "22",
      mp4Path,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (mp4Res.status === 0 && existsSync(mp4Path)) {
    outputs.mp4 = mp4Path;
  }

  const gifRes = spawnSync(
    ffmpegBin,
    [
      "-y",
      "-i",
      webmPath,
      "-vf",
      "fps=10,scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
      "-loop",
      "0",
      gifPath,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (gifRes.status === 0 && existsSync(gifPath)) {
    outputs.gif = gifPath;
  }
  return outputs;
}

async function awaitLayoutReady(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        if (document.fonts && document.fonts.ready) {
          document.fonts.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        } else {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }
      }),
  );
}

async function captureShots(browser, servers, opts) {
  const shots = [];
  const shotSpecs = [
    {
      file: `${opts.tag}-cockpit-light-2x.png`,
      url: `${servers.debuggerUrl}/?theme=light`,
      viewport: { width: 1440, height: 900 },
      waitSelector: ".automaton-svg .svg-node",
    },
    {
      file: `${opts.tag}-cockpit-dark-2x.png`,
      url: `${servers.debuggerUrl}/?theme=dark`,
      viewport: { width: 1440, height: 900 },
      waitSelector: ".automaton-svg .svg-node",
    },
    {
      file: `${opts.tag}-moore-machine-b-2x.png`,
      url: `${servers.debuggerUrl}/?theme=light`,
      viewport: { width: 1440, height: 900 },
      waitSelector: ".automaton-svg .svg-node",
      setup: async (page) => {
        const authorToggle = page.locator('[data-testid="hs-btn-author-toggle"]');
        if ((await authorToggle.count()) > 0 && (await authorToggle.getAttribute("aria-expanded")) === "false") {
          await authorToggle.click();
          await page.waitForSelector('[data-testid="preset-moore-machine-b"]', { state: "visible", timeout: 5000 });
        }
        await page.click('[data-testid="preset-moore-machine-b"]');
        await page.waitForFunction(
          () => (document.querySelector('[data-testid="active-state-pill"]')?.textContent || "").includes("Q4"),
          undefined,
          { timeout: 5000 },
        );
        await page.locator('#outgoing-chips button:has-text("0 → Q2")').first().click();
        await page.waitForFunction(
          () => (document.querySelector('[data-testid="step-counter"]')?.textContent || "").includes("Step 1"),
          undefined,
          { timeout: 5000 },
        );
      },
    },
    {
      file: `${opts.tag}-embed-visual-canvas-2x.png`,
      url: `${servers.debuggerUrl}/?embed=visual-canvas&theme=light`,
      viewport: { width: 1280, height: 800 },
      waitSelector: ".automaton-svg .svg-node",
    },
    {
      file: `${opts.tag}-embed-tables-2x.png`,
      url: `${servers.debuggerUrl}/?embed=tables&theme=light`,
      viewport: { width: 1280, height: 800 },
      waitSelector: "#transition-table-wrap table",
    },
    {
      file: `${opts.tag}-embed-inspector-2x.png`,
      url: `${servers.debuggerUrl}/?embed=inspector&theme=light`,
      viewport: { width: 1280, height: 800 },
      waitSelector: '[data-testid="inspector-panel"]',
    },
    {
      file: `${opts.tag}-mobile-390x844-2x.png`,
      url: `${servers.debuggerUrl}/?theme=light`,
      viewport: { width: 390, height: 844 },
      waitSelector: ".automaton-svg .svg-node",
    },
    {
      file: `${opts.tag}-backlog-panel-threads-2x.png`,
      url: servers.panelBootstrapUrl,
      viewport: { width: 1280, height: 800 },
      waitSelector: '[role="treeitem"]',
      setup: async (page) => {
        await page.locator('[role="treeitem"]').first().click();
        await page.waitForSelector("#gobp-inspector-tab-proof", { timeout: 5000 });
      },
    },
    {
      file: `${opts.tag}-backlog-panel-backlog-2x.png`,
      url: servers.panelBootstrapUrl,
      viewport: { width: 1280, height: 800 },
      waitSelector: "#gobp-tab-backlog",
      setup: async (page) => {
        await page.click("#gobp-tab-backlog");
        await page.waitForFunction(
          () => document.querySelector("#gobp-tab-backlog")?.getAttribute("aria-selected") === "true",
          undefined,
          { timeout: 5000 },
        );
      },
    },
  ];

  const authHeader = servers.debuggerToken ? { authorization: `Bearer ${servers.debuggerToken}` } : {};
  for (const spec of shotSpecs) {
    const ctx = await browser.newContext({
      viewport: spec.viewport,
      deviceScaleFactor: 2,
      extraHTTPHeaders: authHeader,
    });
    try {
      await installLoopbackRouteGuard(ctx);
      const page = await ctx.newPage();
      await page.goto(spec.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(spec.waitSelector, { timeout: 10_000 });
      if (spec.setup) {
        await spec.setup(page);
      }
      await awaitLayoutReady(page);
      const outPath = join(opts.outShots, spec.file);
      await page.screenshot({ path: outPath, fullPage: false });
      shots.push(outPath);
    } finally {
      await ctx.close();
    }
  }
  return shots;
}

async function recordWalkthrough(browser, videoTmpDir, viewport, recordFn, finalWebmPath) {
  const recSub = mkdtempSync(join(videoTmpDir, "rec-"));
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    recordVideo: { dir: recSub, size: viewport },
    extraHTTPHeaders: showcaseAuthHeader,
  });
  let video = null;
  try {
    await installLoopbackRouteGuard(ctx);
    const page = await ctx.newPage();
    video = page.video();
    await recordFn(page);
  } finally {
    await ctx.close().catch(() => {});
  }
  try {
    const srcVideo = video ? await video.path().catch(() => null) : null;
    if (srcVideo && existsSync(srcVideo)) {
      copyFileSync(srcVideo, finalWebmPath);
    } else {
      const files = readdirSync(recSub).filter((f) => f.endsWith(".webm"));
      if (files.length > 0) {
        copyFileSync(join(recSub, files[0]), finalWebmPath);
      }
    }
  } finally {
    rmSync(recSub, { recursive: true, force: true });
  }
}

async function captureC4DrilldownFlow(browser, servers, opts, videoTmpDir, ffmpegBin) {
  const shots = [];
  const webmPath = join(opts.outVideos, `${opts.tag}-c4-drilldown.webm`);
  const mp4Path = join(opts.outVideos, `${opts.tag}-c4-drilldown.mp4`);
  const gifPath = join(opts.outVideos, `${opts.tag}-c4-drilldown.gif`);

  // First check whether interactive C4 controls exist
  const probeCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, extraHTTPHeaders: showcaseAuthHeader });
  let hasC4Ui = false;
  try {
    await installLoopbackRouteGuard(probeCtx);
    const probePage = await probeCtx.newPage();
    await probePage.goto(`${servers.debuggerUrl}/?theme=light`, { waitUntil: "domcontentloaded" });
    await probePage.waitForSelector(".automaton-svg .svg-node", { timeout: 10_000 });
    hasC4Ui = await probePage.evaluate(() =>
      Boolean(
        document.querySelector(
          '[data-testid="hs-c4-down"], [data-testid="hs-c4-breadcrumbs"], [data-testid="c4-layer-down"], [data-testid="c4-breadcrumb"], [data-testid^="c4-node-"]',
        ),
      ),
    );
  } finally {
    await probeCtx.close();
  }

  if (!hasC4Ui && opts.flow !== "c4-drilldown" && opts.tag === "before") {
    return { executed: false, reason: "Interactive C4 UI not present on baseline", shots, media: null };
  }

  await recordWalkthrough(
    browser,
    videoTmpDir,
    { width: 1280, height: 800 },
    async (page) => {
      await page.goto(`${servers.debuggerUrl}/?theme=light`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".automaton-svg .svg-node", { timeout: 10_000 });
      await awaitLayoutReady(page);
      await page.waitForTimeout(350);

      const downBtn = page
        .locator('[data-testid="hs-c4-down"], [data-testid="c4-layer-down"], button[aria-label*="Layer Down"]')
        .first();
      const upBtn = page
        .locator('[data-testid="hs-c4-up"], [data-testid="c4-layer-up"], button[aria-label*="Layer Up"]')
        .first();
      const clickableNodes = page.locator('[data-testid^="hs-c4-card-"], [data-testid^="c4-node-"]');
      const crumbs = page.locator('[data-testid^="hs-c4-crumb-"], [data-testid^="c4-crumb-"]');

      // Capture starting automaton view, then zoom UP through C4 layers and click DOWN back to Automaton
      const kfStart = join(opts.outShots, `${opts.tag}-c4-drilldown-01-automaton-2x.png`);
      await page.screenshot({ path: kfStart, fullPage: false });
      shots.push(kfStart);

      // Zoom Up to top-level Context
      for (let step = 0; step < 4; step++) {
        if ((await upBtn.count()) > 0 && !(await upBtn.isDisabled())) {
          await upBtn.click();
          await page.waitForTimeout(450);
          const kf = join(opts.outShots, `${opts.tag}-c4-drilldown-0${step + 2}-up-2x.png`);
          await page.screenshot({ path: kf, fullPage: false });
          shots.push(kf);
        }
      }

      // Click Down back through Context -> Harness -> Session -> Automaton
      for (let step = 0; step < 4; step++) {
        if ((await downBtn.count()) > 0 && !(await downBtn.isDisabled())) {
          await downBtn.click();
        } else if ((await clickableNodes.count()) > 0) {
          await clickableNodes.first().click();
        } else {
          break;
        }
        await page.waitForTimeout(450);
        const kf = join(opts.outShots, `${opts.tag}-c4-drilldown-0${step + 6}-down-2x.png`);
        await page.screenshot({ path: kf, fullPage: false });
        shots.push(kf);
      }

      // Jump back to top via breadcrumb
      if ((await crumbs.count()) > 0) {
        await crumbs.first().click();
        await page.waitForTimeout(450);
      }
      const kfBack = join(opts.outShots, `${opts.tag}-c4-drilldown-back-2x.png`);
      await page.screenshot({ path: kfBack, fullPage: false });
      shots.push(kfBack);
    },
    webmPath,
  );

  const media = transcodeMedia(ffmpegBin, webmPath, mp4Path, gifPath);
  return { executed: true, shots, media };
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.outShots, { recursive: true });
  mkdirSync(opts.outVideos, { recursive: true });

  const videoTmpDir = mkdtempSync(join(os.tmpdir(), "moore-showcase-vid-"));
  const servers = await startIsolatedServers(opts.targetRepo);
  showcaseAuthHeader = servers.debuggerToken ? { authorization: `Bearer ${servers.debuggerToken}` } : {};
  let browser = null;
  const ffmpegBin = findFfmpeg();

  const manifest = {
    ok: true,
    tag: opts.tag,
    flow: opts.flow,
    targetRepo: opts.targetRepo,
    capturedAt: new Date().toISOString(),
    ffmpeg: ffmpegBin,
    shots: [],
    videos: {},
    c4Drilldown: null,
  };

  try {
    const launched = await launchIsolatedBrowser();
    browser = launched.browser;

    if (opts.flow === "badge-letters") {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, extraHTTPHeaders: showcaseAuthHeader });
      try {
        await installLoopbackRouteGuard(ctx);
        const page = await ctx.newPage();
        await page.goto(`${servers.debuggerUrl}/?theme=light`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector(".automaton-svg .svg-node", { timeout: 10_000 });
        await awaitLayoutReady(page);
        const outPath = join(opts.outShots, `${opts.tag}-harness-badge-letters-2x.png`);
        await page.screenshot({ path: outPath, fullPage: false });
        manifest.shots.push(outPath);
      } finally {
        await ctx.close();
      }
    }

    if (opts.flow === "all" || opts.flow === "cockpit") {
      manifest.shots.push(...(await captureShots(browser, servers, opts)));
      // Capture 1-panel focus shot if Hollow Shell 1-Panel toggle is present
      const p1Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, extraHTTPHeaders: showcaseAuthHeader });
      try {
        await installLoopbackRouteGuard(p1Ctx);
        const p1Page = await p1Ctx.newPage();
        await p1Page.goto(`${servers.debuggerUrl}/?theme=light&panels=1`, { waitUntil: "domcontentloaded" });
        await p1Page.waitForSelector(".automaton-svg .svg-node", { timeout: 10_000 });
        const has1Panel = await p1Page.evaluate(() => document.documentElement.getAttribute("data-panels") === "1");
        if (has1Panel) {
          await awaitLayoutReady(p1Page);
          const p1Out = join(opts.outShots, `${opts.tag}-cockpit-1panel-light-2x.png`);
          await p1Page.screenshot({ path: p1Out, fullPage: false });
          manifest.shots.push(p1Out);
        }
      } finally {
        await p1Ctx.close();
      }

      const cockpitWebm = join(opts.outVideos, `${opts.tag}-moore-cockpit-walkthrough.webm`);
      const cockpitMp4 = join(opts.outVideos, `${opts.tag}-moore-cockpit-walkthrough.mp4`);
      const cockpitGif = join(opts.outVideos, `${opts.tag}-moore-cockpit-walkthrough.gif`);

      await recordWalkthrough(
        browser,
        videoTmpDir,
        { width: 1280, height: 800 },
        async (page) => {
          await page.goto(`${servers.debuggerUrl}/?theme=light`, { waitUntil: "domcontentloaded" });
          await page.waitForSelector(".automaton-svg .svg-node", { timeout: 10_000 });
          await page.waitForTimeout(450);

          // Load Moore Machine B preset (expand Hollow Shell Author drawer if collapsed)
          const authorToggle = page.locator('[data-testid="hs-btn-author-toggle"]');
          if ((await authorToggle.count()) > 0 && (await authorToggle.getAttribute("aria-expanded")) === "false") {
            await authorToggle.click();
            await page.waitForSelector('[data-testid="preset-moore-machine-b"]', { state: "visible", timeout: 5000 });
          }
          await page.click('[data-testid="preset-moore-machine-b"]');
          await page.waitForTimeout(550);

          // Step Q4 -> Q2 -> Q1 -> Q3 -> Q2
          await page.locator('#outgoing-chips button:has-text("0 → Q2")').first().click();
          await page.waitForTimeout(450);
          await page.locator('#outgoing-chips button:has-text("0 → Q1")').first().click();
          await page.waitForTimeout(450);
          await page.locator('#outgoing-chips button:has-text("1 → Q3")').first().click();
          await page.waitForTimeout(450);
          await page.locator('#outgoing-chips button:has-text("1 → Q2")').first().click();
          await page.waitForTimeout(450);

          // Time-travel scrub back to step 1
          await page.click('[data-testid="tt-step-1"]');
          await page.waitForTimeout(450);

          // Toggle breakpoint on first edge pill
          await page.locator('[data-testid^="edge-pill-"]').first().click();
          await page.waitForTimeout(400);

          // Open Debug Workbench via icon button & inspect OMC Parity tab
          await page.click('[data-testid="btn-icon-debug"]');
          await page.waitForTimeout(450);
          await page.click('[data-testid="tab-omc"]');
          await page.waitForTimeout(450);

          // Toggle theme briefly for contrast showcase
          await page.click('[data-testid="btn-theme"]');
          await page.waitForTimeout(550);
        },
        cockpitWebm,
      );

      manifest.videos.mooreCockpit = transcodeMedia(ffmpegBin, cockpitWebm, cockpitMp4, cockpitGif);
    }

    if (opts.flow === "all" || opts.flow === "backlog") {
      const backlogWebm = join(opts.outVideos, `${opts.tag}-backlog-panel-walkthrough.webm`);
      await recordWalkthrough(
        browser,
        videoTmpDir,
        { width: 1280, height: 800 },
        async (page) => {
          await page.goto(servers.panelBootstrapUrl, { waitUntil: "domcontentloaded" });
          await page.waitForSelector('[role="treeitem"]', { timeout: 10_000 });
          await page.waitForTimeout(450);

          await page.locator('[role="treeitem"]').first().click();
          await page.waitForTimeout(500);
          await page.click("#gobp-inspector-tab-policy");
          await page.waitForTimeout(500);
          await page.click("#gobp-inspector-tab-stalls");
          await page.waitForTimeout(500);
          await page.click("#gobp-tab-backlog");
          await page.waitForTimeout(600);
        },
        backlogWebm,
      );
      manifest.videos.backlogPanel = { webm: backlogWebm };
    }

    if (opts.flow === "c4-drilldown" || opts.tag === "after") {
      const c4Res = await captureC4DrilldownFlow(browser, servers, opts, videoTmpDir, ffmpegBin);
      manifest.c4Drilldown = c4Res;
      if (c4Res.shots?.length) manifest.shots.push(...c4Res.shots);
    }
  } finally {
    await browser?.close().catch(() => {});
    await servers.cleanup();
    rmSync(videoTmpDir, { recursive: true, force: true });
  }

  const manifestPath = join(opts.outVideos, `${opts.tag}-showcase-manifest.json`);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(
    `[capture-showcase] tag=${opts.tag} shots=${manifest.shots.length} cockpitWebm=${manifest.videos.mooreCockpit?.webm || "none"} cockpitMp4=${manifest.videos.mooreCockpit?.mp4 || "none"} cockpitGif=${manifest.videos.mooreCockpit?.gif || "none"} backlogWebm=${manifest.videos.backlogPanel?.webm || "none"}`,
  );
}

run().catch((err) => {
  console.error(`[capture-showcase] FATAL: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exit(1);
});
