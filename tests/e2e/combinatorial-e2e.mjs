#!/usr/bin/env bun
/**
 * tests/e2e/combinatorial-e2e.mjs
 *
 * 700+ assertion combinatorial headless Playwright E2E suite covering:
 *   - 5 viewports x 2 themes on Moore Debugger `/`
 *   - 4 `?embed=` modes x 3 viewports x 2 themes
 *   - SVG edge-pill / state-node / state-label / bp-chip / edge-badge bounding-box collision & viewBox bounds matrix
 *   - Presets (Moore Machine B + OMC presets) & deterministic stepping
 *   - Time-Travel scrubbing, keyboard shortcuts (Space/F/R), breakpoints, slash breakpoints, control icons
 *   - Simple Mode + Stealth Mode non-detection proof
 *   - OMC Parity / Feature Bridge + `.sm` v0 import/export round-trip
 *   - C4 Hierarchy backend API + Interactive C4 Click-Down / Back-Up UI probe
 *   - Hollow OpenCode Shell & Warm Beige Academia Pencil+Paper Contract Probe
 *   - Isolated live `orchestrators-backlog` panel across viewports (Threads/Agents, Proof, Policy, Stalls, Backlog)
 *
 * Usage:
 *   bun tests/e2e/combinatorial-e2e.mjs [--profile auto|baseline|hollow-shell] [--report <path>] [--target-repo <dir>]
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  installLoopbackRouteGuard,
  launchIsolatedBrowser,
  startIsolatedServers,
} from "./lib/e2e-harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = resolve(HERE, "..", "..");

function parseArgs(argv) {
  const opts = {
    profile: "auto",
    report: null,
    targetRepo: DEFAULT_REPO,
    minAssertions: 0,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--profile") opts.profile = argv[++i] || "auto";
    else if (a === "--report") opts.report = argv[++i] || null;
    else if (a === "--target-repo") opts.targetRepo = resolve(argv[++i] || DEFAULT_REPO);
    else if (a === "--min-assertions") {
      opts.minAssertions = Number(argv[++i] || 0);
      if (!Number.isInteger(opts.minAssertions) || opts.minAssertions < 0) {
        throw new Error(`Invalid --min-assertions "${argv[i]}"`);
      }
    }
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: bun tests/e2e/combinatorial-e2e.mjs [--profile auto|baseline|hollow-shell] [--report <path>] [--target-repo <dir>] [--min-assertions <n>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!["auto", "baseline", "hollow-shell"].includes(opts.profile)) {
    throw new Error(`Invalid --profile "${opts.profile}"`);
  }
  return opts;
}

class AssertionTracker {
  constructor() {
    this.total = 0;
    this.passed = 0;
    this.failed = 0;
    this.categories = {};
    this.failures = [];
  }

  record(category, label, condition, detail = "") {
    this.total++;
    if (!this.categories[category]) {
      this.categories[category] = { total: 0, passed: 0, failed: 0 };
    }
    this.categories[category].total++;
    if (condition) {
      this.passed++;
      this.categories[category].passed++;
    } else {
      this.failed++;
      this.categories[category].failed++;
      this.failures.push({ category, label, detail: String(detail || "Assertion failed") });
    }
  }

  eq(category, label, actual, expected) {
    this.record(
      category,
      label,
      actual === expected,
      actual === expected ? "" : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }

  gte(category, label, actual, min) {
    this.record(
      category,
      label,
      typeof actual === "number" && actual >= min,
      `expected >= ${min}, got ${actual}`,
    );
  }

  lte(category, label, actual, max) {
    this.record(
      category,
      label,
      typeof actual === "number" && actual <= max,
      `expected <= ${max}, got ${actual}`,
    );
  }

  contains(category, label, haystack, needle) {
    const ok = typeof haystack === "string" && haystack.includes(needle);
    this.record(category, label, ok, ok ? "" : `expected "${haystack}" to contain "${needle}"`);
  }
}

function attachPageTelemetry(page) {
  const telemetry = {
    consoleErrors: [],
    cspIpv6Warnings: [],
    pageErrors: [],
    failedRequests: [],
  };
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      if (text.includes("http://[::1]:*") && text.includes("Content Security Policy")) {
        telemetry.cspIpv6Warnings.push(text);
      } else if (text.includes("http://[::1]:*") && text.includes("Content-Security-Policy")) {
        telemetry.cspIpv6Warnings.push(text);
      } else {
        telemetry.consoleErrors.push(text);
      }
    }
  });
  page.on("pageerror", (err) => {
    telemetry.pageErrors.push(err instanceof Error ? err.message : String(err));
  });
  page.on("requestfailed", (req) => {
    const url = req.url();
    if (!url.includes("/api/ui/watch")) {
      telemetry.failedRequests.push(`${req.method()} ${url}: ${req.failure()?.errorText || "failed"}`);
    }
  });
  return telemetry;
}

let debuggerAuthHeader = {};

async function apiJson(baseUrl, path, init = {}) {
  const origin = new URL(baseUrl).origin;
  const res = await fetch(baseUrl + path, {
    ...init,
    headers: {
      "content-type": "application/json",
      origin,
      ...debuggerAuthHeader,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, ok: res.ok, json, text };
}

function parseRgbString(cssColor) {
  const m = String(cssColor || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
}

function rgbToHex(rgb) {
  if (!rgb) return null;
  const toHex = (n) => n.toString(16).padStart(2, "0");
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`.toLowerCase();
}

async function collectSvgCollisions(page, presetId, presetName) {
  return page.evaluate(({ presetId, presetName }) => {
    const svg = document.querySelector(".automaton-svg");
    const svgBox = svg ? svg.getBoundingClientRect() : null;
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const overlapArea = (a, b, pad = 0) => {
      const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left) - pad);
      const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) - pad);
      return x * y;
    };

    const nodes = Array.from(document.querySelectorAll(".svg-node")).map((g) => {
      const circle = g.querySelector(".svg-node-circle") || g;
      return {
        id: g.getAttribute("data-state-id") || g.getAttribute("data-testid") || "node",
        rect: box(circle),
      };
    });
    const labels = Array.from(document.querySelectorAll(".svg-node-sub")).map((t) => ({
      text: (t.textContent || "").trim(),
      rect: box(t),
    }));
    const pills = Array.from(document.querySelectorAll(".svg-edge-pill")).map((p) => ({
      id: p.getAttribute("data-testid") || (p.textContent || "").trim(),
      text: (p.textContent || "").trim(),
      rect: box(p),
    }));
    const badges = Array.from(document.querySelectorAll(".svg-step-badge")).map((b) => ({
      text: (b.textContent || "").trim(),
      rect: box(b),
    }));
    const bpChips = Array.from(document.querySelectorAll(".svg-bp-chip")).map((c) => ({
      text: (c.textContent || "").trim(),
      rect: box(c),
    }));

    const offenders = [];
    let pillNodeOverlaps = 0;
    let pillPillOverlaps = 0;
    let pillLabelOverlaps = 0;
    let pillBadgeOverlaps = 0;
    let pillBpChipOverlaps = 0;
    let badgeBadgeOverlaps = 0;
    let badgeNodeOverlaps = 0;
    let pillEllipsisTruncations = 0;
    let outOfSvgBoundsCount = 0;

    for (const p of pills) {
      if (p.text.endsWith("...") || p.text.endsWith("…")) {
        pillEllipsisTruncations++;
        offenders.push({ type: "pill-ellipsis-truncated", a: p.text, b: "pill-text", area: 0 });
      }
      for (const n of nodes) {
        const area = overlapArea(p.rect, n.rect, 0.5);
        if (area > 0) {
          pillNodeOverlaps++;
          offenders.push({ type: "pill-vs-node", a: p.text, b: n.id, area: Math.round(area) });
        }
      }
      for (const l of labels) {
        const area = overlapArea(p.rect, l.rect, 0.5);
        if (area > 0) {
          pillLabelOverlaps++;
          offenders.push({ type: "pill-vs-label", a: p.text, b: l.text, area: Math.round(area) });
        }
      }
      for (const b of badges) {
        const area = overlapArea(p.rect, b.rect, 0.5);
        if (area > 0) {
          pillBadgeOverlaps++;
          offenders.push({ type: "pill-vs-badge", a: p.text, b: b.text, area: Math.round(area) });
        }
      }
      for (const bp of bpChips) {
        const area = overlapArea(p.rect, bp.rect, 0.5);
        if (area > 0) {
          pillBpChipOverlaps++;
          offenders.push({ type: "pill-vs-bp-chip", a: p.text, b: bp.text, area: Math.round(area) });
        }
      }
    }

    for (const b of badges) {
      for (const n of nodes) {
        const area = overlapArea(b.rect, n.rect, 0.5);
        if (area > 0) {
          badgeNodeOverlaps++;
          offenders.push({ type: "badge-vs-node", a: b.text, b: n.id, area: Math.round(area) });
        }
      }
    }

    for (let i = 0; i < badges.length; i++) {
      for (let j = i + 1; j < badges.length; j++) {
        const area = overlapArea(badges[i].rect, badges[j].rect, 0.5);
        if (area > 0) {
          badgeBadgeOverlaps++;
          offenders.push({ type: "badge-vs-badge", a: badges[i].text, b: badges[j].text, area: Math.round(area) });
        }
      }
    }

    for (let i = 0; i < pills.length; i++) {
      for (let j = i + 1; j < pills.length; j++) {
        const area = overlapArea(pills[i].rect, pills[j].rect, 0.5);
        if (area > 0) {
          pillPillOverlaps++;
          offenders.push({ type: "pill-vs-pill", a: pills[i].text, b: pills[j].text, area: Math.round(area) });
        }
      }
    }

    if (svgBox) {
      for (const item of [...nodes, ...pills, ...labels, ...badges, ...bpChips]) {
        const r = item.rect;
        if (
          r.left < svgBox.left - 2 ||
          r.top < svgBox.top - 2 ||
          r.right > svgBox.right + 2 ||
          r.bottom > svgBox.bottom + 2
        ) {
          outOfSvgBoundsCount++;
          offenders.push({ type: "out-of-svg-bounds", a: item.id || item.text || "element", b: "svg-stage", area: 0 });
        }
      }
    }

    return {
      presetId,
      presetName,
      totalNodes: nodes.length,
      totalPills: pills.length,
      totalLabels: labels.length,
      totalBadges: badges.length,
      totalBpChips: bpChips.length,
      pillNodeOverlaps,
      pillPillOverlaps,
      pillLabelOverlaps,
      pillBadgeOverlaps,
      pillBpChipOverlaps,
      badgeBadgeOverlaps,
      badgeNodeOverlaps,
      pillEllipsisTruncations,
      outOfSvgBoundsCount,
      offenders: offenders.slice(0, 20),
    };
  }, { presetId, presetName });
}

async function waitForUiCondition(page, predicateFn, arg, timeout = 5000) {
  await page.waitForFunction(predicateFn, arg, { timeout });
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  const t = new AssertionTracker();
  const startedAt = new Date().toISOString();
  const t0 = performance.now();

  const servers = await startIsolatedServers(opts.targetRepo);
  debuggerAuthHeader = servers.debuggerToken ? { authorization: `Bearer ${servers.debuggerToken}` } : {};
  let browser = null;
  let executablePath = null;
  let playwrightSource = null;

  const diagnostics = {
    svgCollisionDiagnostics: [],
    tableHeaderDiagnostics: [],
    composerClippingDiagnostics: [],
    shellContract: null,
    c4UiInteractiveStatus: "missing-in-baseline-public",
    c4UiLevelsVisited: [],
    c4UiReturnedToTop: null,
    crossOriginBreakpointCommandProbe: null,
    cspIpv6HeaderWarningsSample: [],
    cspIpv6HeaderWarningCount: 0,
    viewportMetrics: [],
  };

  try {
    const launched = await launchIsolatedBrowser();
    browser = launched.browser;
    executablePath = launched.executablePath;
    playwrightSource = launched.playwrightSource;
    // =========================================================================
    // 1. 5 Viewports x 2 Themes on Standalone Debugger `/`
    // =========================================================================
    const viewports = [
      { name: "mobile-390x844", width: 390, height: 844 },
      { name: "tablet-1024x768", width: 1024, height: 768 },
      { name: "laptop-1280x800", width: 1280, height: 800 },
      { name: "desktop-1440x900", width: 1440, height: 900 },
      { name: "fhd-1920x1080", width: 1920, height: 1080 },
    ];
    const themes = ["light", "dark"];

    for (const vp of viewports) {
      for (const theme of themes) {
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, extraHTTPHeaders: debuggerAuthHeader });
        try {
          const blockedExternal = await installLoopbackRouteGuard(ctx);
          const page = await ctx.newPage();
          const tel = attachPageTelemetry(page);
          const cell = `${vp.name}/${theme}`;

          await page.goto(`${servers.debuggerUrl}/?theme=${theme}`, { waitUntil: "domcontentloaded" });
          await page.waitForSelector(".automaton-svg .svg-node", { timeout: 10_000 });
          await page.waitForSelector("#preset-chips button", { state: "attached", timeout: 10_000 });

          const probe = await page.evaluate(() => {
            const rect = (sel) => {
              const el = document.querySelector(sel);
              if (!el) return null;
              const r = el.getBoundingClientRect();
              const st = getComputedStyle(el);
              return {
                width: Math.round(r.width),
                height: Math.round(r.height),
                visible: st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0,
              };
            };
            const checkTableThOverlaps = (wrapSel) => {
              const wrap = document.querySelector(wrapSel);
              if (!wrap) return { thCount: 0, thOverlaps: 0, offenders: [] };
              const ths = Array.from(wrap.querySelectorAll("th"))
                .map((el) => ({ text: (el.textContent || "").trim(), r: el.getBoundingClientRect() }))
                .filter((x) => x.r.width > 0 && x.r.height > 0);
              let thOverlaps = 0;
              const offenders = [];
              for (let i = 0; i < ths.length; i++) {
                for (let j = i + 1; j < ths.length; j++) {
                  const a = ths[i].r;
                  const b = ths[j].r;
                  const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left) - 0.5);
                  const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) - 0.5);
                  if (ox * oy > 0) {
                    thOverlaps++;
                    offenders.push(`${ths[i].text} vs ${ths[j].text}`);
                  }
                }
              }
              return { thCount: ths.length, thOverlaps, offenders };
            };
            const imgs = Array.from(document.querySelectorAll("img"));
            const brokenImgs = imgs.filter((i) => !i.complete || i.naturalWidth === 0).length;
            const bodyBg = getComputedStyle(document.body).backgroundColor;
            const docTheme = document.documentElement.getAttribute("data-theme") || "dark";
            const svgNodes = document.querySelectorAll(".automaton-svg .svg-node").length;
            const svgEdges = document.querySelectorAll(".automaton-svg .svg-edge-path").length;
            const svgPills = document.querySelectorAll(".automaton-svg .svg-edge-pill").length;
            const svgBadges = document.querySelectorAll(".automaton-svg .svg-step-badge").length;
            const tRows = document.querySelectorAll("#transition-table-wrap tbody tr").length;
            const oRows = document.querySelectorAll("#output-table-wrap tbody tr").length;
            const presetChips = document.querySelectorAll("#preset-chips button").length;
            const outChips = document.querySelectorAll("#outgoing-chips button").length;
            const ttStep0 = Boolean(document.querySelector('[data-testid="tt-step-0"]'));
            const livenessText = (document.querySelector('[data-testid="liveness-badge"]')?.textContent || "").trim();
            const statePillText = (document.querySelector('[data-testid="active-state-pill"]')?.textContent || "").trim();
            const stepCounterText = (document.querySelector('[data-testid="step-counter"]')?.textContent || "").trim();
            const frozenText = (document.querySelector('[data-testid="frozen-badge"]')?.textContent || "").trim();
            const transitionTh = checkTableThOverlaps("#transition-table-wrap");
            const outputTh = checkTableThOverlaps("#output-table-wrap");

            const tStart = performance.now();
            const tabOmc = document.getElementById("tab-omc");
            if (tabOmc) tabOmc.click();
            const tabSwitchMs = performance.now() - tStart;
            const tabSpec = document.getElementById("tab-spec");
            if (tabSpec) tabSpec.click();
            const specSelected = document.querySelector('[data-testid="tab-spec"]')?.getAttribute("aria-selected");

            return {
              title: document.title,
              docTheme,
              bodyBg,
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
              brokenImgs,
              svgNodes,
              svgEdges,
              svgPills,
              svgBadges,
              tRows,
              oRows,
              presetChips,
              outChips,
              ttStep0,
              livenessText,
              statePillText,
              stepCounterText,
              frozenText,
              specSelected,
              transitionTh,
              outputTh,
              tabSwitchMs,
              boxes: {
                topbar: rect('[data-testid="topbar"]'),
                canvasPanel: rect('[data-testid="canvas-panel"]'),
                svgStage: rect('[data-testid="svg-stage"]'),
                svg: rect(".automaton-svg"),
                transitionTable: rect('[data-testid="transition-table-wrap"]'),
                outputTable: rect('[data-testid="output-table-wrap"]'),
                inspectorPanel: rect('[data-testid="inspector-panel"]'),
                singlePanelSwitch: rect('#hs-single-sidepanel'),
                btnCompile: rect('[data-testid="btn-compile"]'),
                btnStep: rect('[data-testid="btn-step"]'),
                btnFreeze: rect('[data-testid="btn-freeze"]'),
                btnTheme: rect('[data-testid="btn-theme"]'),
                btnRecord: rect('[data-testid="btn-icon-record"]'),
                btnPause: rect('[data-testid="btn-icon-pause"]'),
                btnDebug: rect('[data-testid="btn-icon-debug"]'),
                btnRun: rect('[data-testid="btn-icon-run"]'),
              },
            };
          });

          if (tel.cspIpv6Warnings.length > 0) {
            diagnostics.cspIpv6HeaderWarningCount += tel.cspIpv6Warnings.length;
            if (diagnostics.cspIpv6HeaderWarningsSample.length === 0) {
              diagnostics.cspIpv6HeaderWarningsSample = tel.cspIpv6Warnings.slice(0, 3);
            }
          }
          t.eq("viewport-matrix", `${cell}:zero-external-requests`, blockedExternal.length, 0);
          t.eq("viewport-matrix", `${cell}:zero-app-console-errors`, tel.consoleErrors.length, 0);
          t.eq("viewport-matrix", `${cell}:zero-page-errors`, tel.pageErrors.length, 0);
          t.eq("viewport-matrix", `${cell}:zero-failed-requests`, tel.failedRequests.length, 0);
          t.eq("viewport-matrix", `${cell}:theme-attr`, probe.docTheme, theme);
          t.eq("viewport-matrix", `${cell}:zero-broken-images`, probe.brokenImgs, 0);
          t.lte("viewport-matrix", `${cell}:no-horizontal-overflow`, probe.scrollWidth, probe.clientWidth + 2);
          t.gte("viewport-matrix", `${cell}:svg-nodes>=4`, probe.svgNodes, 4);
          t.gte("viewport-matrix", `${cell}:svg-edges>=4`, probe.svgEdges, 4);
          t.gte("viewport-matrix", `${cell}:svg-pills>=4`, probe.svgPills, 4);
          t.gte("viewport-matrix", `${cell}:svg-badges>=4`, probe.svgBadges, 4);
          t.gte("viewport-matrix", `${cell}:transition-rows>=4`, probe.tRows, 4);
          t.gte("viewport-matrix", `${cell}:output-rows>=4`, probe.oRows, 4);
          t.gte("viewport-matrix", `${cell}:transition-th>=2`, probe.transitionTh.thCount, 2);
          t.eq("viewport-matrix", `${cell}:transition-th-non-overlap`, probe.transitionTh.thOverlaps, 0);
          t.gte("viewport-matrix", `${cell}:output-th>=2`, probe.outputTh.thCount, 2);
          t.eq("viewport-matrix", `${cell}:output-th-non-overlap`, probe.outputTh.thOverlaps, 0);
          t.gte("viewport-matrix", `${cell}:preset-chips>=1`, probe.presetChips, 1);
          t.gte("viewport-matrix", `${cell}:outgoing-chips>=1`, probe.outChips, 1);
          t.eq("viewport-matrix", `${cell}:tt-step-0-present`, probe.ttStep0, true);
          t.contains("viewport-matrix", `${cell}:liveness-deadlock-free`, probe.livenessText, "Deadlock-Free");
          t.record("viewport-matrix", `${cell}:state-pill-nonempty`, probe.statePillText.length > 0);
          t.contains("viewport-matrix", `${cell}:step-counter-text`, probe.stepCounterText, "Step");
          t.contains("viewport-matrix", `${cell}:frozen-badge-live`, probe.frozenText, "Live");
          t.eq("viewport-matrix", `${cell}:spec-tab-selected`, probe.specSelected, "true");
          t.lte("viewport-matrix", `${cell}:tab-switch-responsive<50ms`, probe.tabSwitchMs, 50);

          diagnostics.tableHeaderDiagnostics.push({
            cell,
            transitionTh: probe.transitionTh,
            outputTh: probe.outputTh,
          });

          const bgRgb = parseRgbString(probe.bodyBg);
          const bgLum = bgRgb ? (bgRgb.r + bgRgb.g + bgRgb.b) / 3 : -1;
          if (theme === "light") {
            t.gte("viewport-matrix", `${cell}:light-bg-luminance`, bgLum, 180);
          } else {
            t.lte("viewport-matrix", `${cell}:dark-bg-luminance`, bgLum, 60);
          }

          for (const [k, b] of Object.entries(probe.boxes)) {
            if (k === "btnCompile") {
              const buildHidden = await page.evaluate(() => {
                const pb = document.getElementById("panel-build");
                const collapsed = Boolean(document.querySelector(".nl-author-bar.is-collapsed"));
                return Boolean(collapsed || (pb && pb.hidden));
              });
              if (buildHidden) {
                t.record("viewport-matrix", `${cell}:author-controls-in-sidepanel-tab`, true);
                continue;
              }
            }
            if (k === "btnPause" || k === "btnRun") {
              t.record(
                "viewport-matrix",
                `${cell}:transport-icon-visible:${k}`,
                Boolean(b && b.visible === true),
                JSON.stringify(b),
              );
              continue;
            }
            if (k === "singlePanelSwitch") {
              continue;
            }
            if (k === "inspectorPanel") {
              const singlePanelBarVisible = await page.evaluate(() => {
                const btn = document.getElementById("hs-single-sidepanel");
                return Boolean(btn && getComputedStyle(btn).display !== "none");
              });
              if (singlePanelBarVisible && !(b && b.visible)) {
                await page.click("#hs-single-sidepanel");
                await page.waitForSelector('[data-testid="inspector-panel"]', { state: "visible", timeout: 5000 });
                const mobileInspector = await page.evaluate(() => {
                  const el = document.querySelector('[data-testid="inspector-panel"]');
                  const r = el.getBoundingClientRect();
                  return {
                    visible: r.width > 0 && r.height > 0,
                    scrollWidth: document.documentElement.scrollWidth,
                    clientWidth: document.documentElement.clientWidth,
                  };
                });
                t.record("viewport-matrix", `${cell}:mobile-inspector-reachable`, mobileInspector.visible, JSON.stringify(mobileInspector));
                t.lte("viewport-matrix", `${cell}:mobile-inspector-no-overflow`, mobileInspector.scrollWidth, mobileInspector.clientWidth + 2);
                await page.click("#hs-single-canvas");
                continue;
              }
            }
            t.record("viewport-matrix", `${cell}:box-visible:${k}`, Boolean(b && b.visible), JSON.stringify(b));
          }

          diagnostics.viewportMetrics.push({
            cell,
            scrollWidth: probe.scrollWidth,
            clientWidth: probe.clientWidth,
            bodyBgHex: rgbToHex(bgRgb),
            tabSwitchMs: Number(probe.tabSwitchMs.toFixed(2)),
          });
        } finally {
          await ctx.close();
        }
      }
    }

    // =========================================================================
    // 2. Embed Matrix (?embed=visual-canvas | tables | inspector | canvas-stage)
    // =========================================================================
    const embedModes = ["visual-canvas", "tables", "inspector", "canvas-stage"];
    const embedVps = [
      { name: "390x844", width: 390, height: 844 },
      { name: "1280x800", width: 1280, height: 800 },
      { name: "1920x1080", width: 1920, height: 1080 },
    ];
    for (const mode of embedModes) {
      for (const vp of embedVps) {
        for (const theme of themes) {
          const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, extraHTTPHeaders: debuggerAuthHeader });
          try {
            const blockedExternal = await installLoopbackRouteGuard(ctx);
            const page = await ctx.newPage();
            const tel = attachPageTelemetry(page);
            const tag = `${mode}/${vp.name}/${theme}`;

            await page.goto(`${servers.debuggerUrl}/?embed=${mode}&theme=${theme}`, { waitUntil: "domcontentloaded" });
            await page.waitForSelector('[data-testid="workbench"]', { timeout: 10_000 });
            if (mode === "visual-canvas" || mode === "canvas-stage") {
              await page.waitForSelector(".automaton-svg .svg-node", { timeout: 10_000 });
            } else if (mode === "tables") {
              await page.waitForSelector("#transition-table-wrap table", { timeout: 10_000 });
            } else if (mode === "inspector") {
              await page.waitForSelector("#panel-spec .subcard", { timeout: 10_000 });
            }

            const emp = await page.evaluate(() => {
              const vis = (sel) => {
                const el = document.querySelector(sel);
                if (!el) return false;
                const r = el.getBoundingClientRect();
                const st = getComputedStyle(el);
                return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
              };
              const checkTh = (wrapSel) => {
                const wrap = document.querySelector(wrapSel);
                if (!wrap) return { thCount: 0, thOverlaps: 0 };
                const ths = Array.from(wrap.querySelectorAll("th"))
                  .map((el) => el.getBoundingClientRect())
                  .filter((r) => r.width > 0 && r.height > 0);
                let thOverlaps = 0;
                for (let i = 0; i < ths.length; i++) {
                  for (let j = i + 1; j < ths.length; j++) {
                    const ox = Math.max(0, Math.min(ths[i].right, ths[j].right) - Math.max(ths[i].left, ths[j].left) - 0.5);
                    const oy = Math.max(0, Math.min(ths[i].bottom, ths[j].bottom) - Math.max(ths[i].top, ths[j].top) - 0.5);
                    if (ox * oy > 0) thOverlaps++;
                  }
                }
                return { thCount: ths.length, thOverlaps };
              };
              return {
                dataEmbed: document.documentElement.getAttribute("data-embed"),
                svgVis: vis(".automaton-svg"),
                tablesVis: vis('[data-testid="transition-table-wrap"] table') && vis('[data-testid="output-table-wrap"] table'),
                inspectorVis: vis('[data-testid="inspector-panel"]'),
                topbarVis: vis('[data-testid="topbar"]'),
                canvasPanelVis: vis('[data-testid="canvas-panel"]'),
                transitionTh: checkTh("#transition-table-wrap"),
                outputTh: checkTh("#output-table-wrap"),
                scrollHeight: document.documentElement.scrollHeight,
                innerHeight: window.innerHeight,
                scrollWidth: document.documentElement.scrollWidth,
                clientWidth: document.documentElement.clientWidth,
                brokenImgs: Array.from(document.querySelectorAll("img")).filter((i) => !i.complete || i.naturalWidth === 0).length,
              };
            });

            if (tel.cspIpv6Warnings.length > 0) {
              diagnostics.cspIpv6HeaderWarningCount += tel.cspIpv6Warnings.length;
            }
            t.eq("embed-matrix", `${tag}:zero-external-requests`, blockedExternal.length, 0);
            t.eq("embed-matrix", `${tag}:zero-app-console-errors`, tel.consoleErrors.length, 0);
            t.eq("embed-matrix", `${tag}:zero-page-errors`, tel.pageErrors.length, 0);
            t.eq("embed-matrix", `${tag}:zero-broken-images`, emp.brokenImgs, 0);
            t.lte("embed-matrix", `${tag}:no-horizontal-overflow`, emp.scrollWidth, emp.clientWidth + 2);
            t.eq("embed-matrix", `${tag}:data-embed`, emp.dataEmbed, mode);

            if (mode === "visual-canvas") {
              t.eq("embed-matrix", `${tag}:svg-visible`, emp.svgVis, true);
              t.eq("embed-matrix", `${tag}:tables-hidden`, emp.tablesVis, false);
              t.eq("embed-matrix", `${tag}:inspector-hidden`, emp.inspectorVis, false);
            } else if (mode === "tables") {
              t.eq("embed-matrix", `${tag}:tables-visible`, emp.tablesVis, true);
              t.eq("embed-matrix", `${tag}:svg-hidden`, emp.svgVis, false);
              t.eq("embed-matrix", `${tag}:inspector-hidden`, emp.inspectorVis, false);
              t.eq("embed-matrix", `${tag}:transition-th-non-overlap`, emp.transitionTh.thOverlaps, 0);
              t.eq("embed-matrix", `${tag}:output-th-non-overlap`, emp.outputTh.thOverlaps, 0);
            } else if (mode === "inspector") {
              t.eq("embed-matrix", `${tag}:inspector-visible`, emp.inspectorVis, true);
              t.eq("embed-matrix", `${tag}:canvas-panel-hidden`, emp.canvasPanelVis, false);
            } else if (mode === "canvas-stage") {
              t.eq("embed-matrix", `${tag}:svg-visible`, emp.svgVis, true);
              t.eq("embed-matrix", `${tag}:topbar-hidden`, emp.topbarVis, false);
              t.eq("embed-matrix", `${tag}:inspector-hidden`, emp.inspectorVis, false);
              t.lte("embed-matrix", `${tag}:no-vertical-overflow`, emp.scrollHeight, emp.innerHeight + 2);
            }
          } finally {
            await ctx.close();
          }
        }
      }
    }

    // =========================================================================
    // 3. Interactive Functional Suite (Presets, Collision Detector, Stepping,
    //    Time-Travel, Breakpoints, Control Icons, C4 UI, Hollow Shell Probe)
    // =========================================================================
    let detectedHollowShellUi = false;
    const mainCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: debuggerAuthHeader });
    try {
      const mainBlockedExternal = await installLoopbackRouteGuard(mainCtx);
      const page = await mainCtx.newPage();
      const mainTel = attachPageTelemetry(page);

      await page.goto(`${servers.debuggerUrl}/?theme=light`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".automaton-svg .svg-node", { timeout: 10_000 });
      await page.waitForSelector("#preset-chips button", { state: "attached", timeout: 10_000 });
      const authorToggle = page.locator('[data-testid="hs-btn-author-toggle"]');
      if ((await authorToggle.count()) > 0 && (await authorToggle.getAttribute("aria-expanded")) === "false") {
        await authorToggle.click();
        await page.waitForSelector('[data-testid="panel-build"]', { state: "visible", timeout: 5_000 });
      }

      // 3A. Hollow OpenCode Shell & Warm Beige Academia Pencil+Paper Contract Probe
      const shellProbe = await page.evaluate(() => {
        const rootCs = getComputedStyle(document.documentElement);
        const bodyCs = getComputedStyle(document.body);
        const stageEl = document.getElementById("svg-stage");
        const stageCs = stageEl ? getComputedStyle(stageEl) : null;
        const bgVar = rootCs.getPropertyValue("--bg-canvas").trim();
        const accentVar = rootCs.getPropertyValue("--accent").trim();
        const stageVar = rootCs.getPropertyValue("--svg-stage-bg").trim();
        const hasPencilFilter = Boolean(document.querySelector("svg filter#pencil-stroke"));
        const hasHatchPatterns = document.querySelectorAll('svg pattern[id^="hatch-"]').length >= 4;
        const hasDotGrid = Boolean(document.querySelector("svg pattern#moore-dots"));
        const hasHollowShellMarker = Boolean(
          document.documentElement.getAttribute("data-shell") === "hollow" ||
            document.querySelector('[data-testid="hs-topstrip"], [data-testid="hollow-opencode-shell"], .hollow-shell, [data-shell="hollow-opencode"]'),
        );
        const hasDashedOwnershipFrame = Boolean(
          document.querySelector('.svg-c4-owner-frame, .hs-c4-owner-tag, [data-testid*="c4-owner"], .c4-ownership-frame'),
        );
        const c4LayerUpBtn = document.querySelector('[data-testid="hs-c4-up"], [data-testid="c4-layer-up"], button[aria-label*="Layer Up"]');
        const c4LayerDownBtn = document.querySelector('[data-testid="hs-c4-down"], [data-testid="c4-layer-down"], button[aria-label*="Layer Down"]');
        const c4Breadcrumb = document.querySelector('[data-testid="hs-c4-breadcrumbs"], [data-testid="c4-breadcrumb"]');
        const c4Nodes = document.querySelectorAll('[data-testid^="hs-c4-card-"], [data-testid^="c4-node-"]');

        const bodyBgHex = (() => {
          const m = String(bodyCs.backgroundColor || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
          if (!m) return null;
          return `#${Number(m[1]).toString(16).padStart(2, "0")}${Number(m[2]).toString(16).padStart(2, "0")}${Number(m[3]).toString(16).padStart(2, "0")}`.toLowerCase();
        })();

        const bodyRgb = (() => {
          const m = String(bodyCs.backgroundColor || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
          return m ? { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) } : null;
        })();

        const isWarmBeige = Boolean(
          bodyRgb && bodyRgb.r >= 230 && bodyRgb.g >= bodyRgb.b && bodyRgb.r - bodyRgb.b >= 6,
        );
        const coldTokens = [
          "#f8fafc", "#0b0e14", "#0369a1", "#38bdf8",
          "#0b1220", "#f8f9fa", "#0b57d0", "#172a45", "#a8c7fa",
        ];
        const hasColdDefaults =
          coldTokens.includes(bgVar.toLowerCase()) ||
          coldTokens.includes(accentVar.toLowerCase()) ||
          coldTokens.includes(String(bodyBgHex || "").toLowerCase());

        const topbarEl = document.querySelector('[data-testid="topbar"]');
        const topstripEl = document.getElementById("hs-topstrip");
        const topbarRect = topbarEl ? topbarEl.getBoundingClientRect() : null;
        const topstripRect = topstripEl ? topstripEl.getBoundingClientRect() : null;
        const singleTopBar = Boolean(
          topbarRect && topstripRect &&
          topbarRect.height <= 46 &&
          Math.abs(topstripRect.top - topbarRect.top) <= 12,
        );
        const visibleText = (document.body?.innerText || "");
        const hasForbiddenUiCopy =
          visibleText.includes("Every Session is always an Orchestrator") ||
          visibleText.includes("(Q, Σ");
        const hasChatComposer = Boolean(
          document.getElementById("hs-composer-input") ||
            document.getElementById("tab-sessions") ||
            document.getElementById("panel-sessions") ||
            document.querySelector(".hs-composer, .hs-session-list"),
        );
        const canvasRect = document.getElementById("canvas-panel")?.getBoundingClientRect() || null;
        const sidePanelEl = document.getElementById("inspector-panel");
        const sidePanelRect = sidePanelEl ? sidePanelEl.getBoundingClientRect() : null;
        const sidePanelTabsCount = sidePanelEl
          ? ["tab-spec", "tab-omc", "tab-debug", "tab-xray"].filter((id) =>
              Boolean(sidePanelEl.querySelector("#" + id)),
            ).length
          : 0;
        const graphWidthRatio2Panel = canvasRect ? canvasRect.width / window.innerWidth : 0;

        return {
          singleTopBar,
          hasForbiddenUiCopy,
          hasChatComposer,
          graphWidthRatio2Panel,
          sidePanelWidth2Panel: sidePanelRect ? Math.round(sidePanelRect.width) : 0,
          sidePanelTabsCount,
          bgVar,
          accentVar,
          stageVar,
          bodyBgHex,
          stageBgCss: stageCs ? stageCs.backgroundColor : null,
          isWarmBeige,
          hasColdDefaults,
          hasPencilFilter,
          hasHatchPatterns,
          hasDotGrid,
          hasHollowShellMarker,
          hasDashedOwnershipFrame,
          c4ControlsCount:
            (c4LayerUpBtn ? 1 : 0) +
            (c4LayerDownBtn ? 1 : 0) +
            (c4Breadcrumb ? 1 : 0) +
            c4Nodes.length,
          hasC4Controls: Boolean(c4LayerUpBtn || c4LayerDownBtn || c4Breadcrumb || c4Nodes.length > 0),
        };
      });

      const shellVerified =
        !shellProbe.hasColdDefaults &&
        shellProbe.isWarmBeige &&
        shellProbe.hasPencilFilter &&
        shellProbe.hasHatchPatterns &&
        shellProbe.hasHollowShellMarker &&
        shellProbe.hasC4Controls;

      diagnostics.shellContract = {
        ...shellProbe,
        shellContractStatus: shellVerified
          ? "hollow-opencode-shell-verified"
          : "baseline-cold-dashboard-detected",
      };

      t.record("shell-contract", "pencil-filter-present", shellProbe.hasPencilFilter);
      t.record("shell-contract", "hatch-patterns-present", shellProbe.hasHatchPatterns);
      t.record("shell-contract", "dot-grid-present", shellProbe.hasDotGrid);

      const isHollowShellUi = Boolean(shellProbe.hasHollowShellMarker);
      detectedHollowShellUi = isHollowShellUi;
      if (isHollowShellUi && opts.profile === "auto") {
        opts.profile = "hollow-shell";
      }
      const useMachineFlyout = isHollowShellUi && (await page.locator('[data-testid="hs-machine-picker-btn"]').isVisible());

      if (opts.profile === "hollow-shell" || detectedHollowShellUi) {
        t.eq("shell-contract", "no-cold-slate-defaults", shellProbe.hasColdDefaults, false);
        t.eq("shell-contract", "warm-beige-vellum-background", shellProbe.isWarmBeige, true);
        t.eq("shell-contract", "hollow-shell-marker-present", shellProbe.hasHollowShellMarker, true);
        t.eq("shell-contract", "hollow-opencode-shell-verified", shellVerified, true);
        t.eq("shell-contract", "c4-interactive-controls-present", shellProbe.hasC4Controls, true);
        t.eq("shell-contract", "c4-dashed-ownership-frame-present", shellProbe.hasDashedOwnershipFrame, true);
        t.eq("shell-contract", "single-topbar-no-two-strips", shellProbe.singleTopBar, true);
        t.eq("shell-contract", "zero-forbidden-session-or-tuple-ui-copy", shellProbe.hasForbiddenUiCopy, false);
        t.eq("shell-contract", "zero-chat-composer-or-sessions-feed", shellProbe.hasChatComposer, false);
        t.gte("shell-contract", "graph-dominant-width-2panel>=0.60", shellProbe.graphWidthRatio2Panel, 0.6);
        t.gte("shell-contract", "side-panel-width-2panel>=340", shellProbe.sidePanelWidth2Panel, 340);
        t.lte("shell-contract", "side-panel-width-2panel<=380", shellProbe.sidePanelWidth2Panel, 380);
        t.eq("shell-contract", "side-panel-hosts-secondary-tabs=4", shellProbe.sidePanelTabsCount, 4);

        // PR #128 review regression guard: #hs-overflow-menu must portal unclipped outside .topbar
        await page.click('[data-testid="hs-btn-more"]');
        const overflowProbe = await page.evaluate(() => {
          const menu = document.getElementById("hs-overflow-menu");
          const simpleBtn = document.getElementById("hs-btn-simple-mode");
          if (!menu) return { found: false };
          const r = menu.getBoundingClientRect();
          const sr = simpleBtn ? simpleBtn.getBoundingClientRect() : null;
          const st = getComputedStyle(menu);
          const tablist = document.querySelector('[data-testid="hs-threads-strip"]');
          const nonTabChildren = tablist
            ? Array.from(tablist.children).filter((ch) => ch.getAttribute("role") !== "tab").length
            : -1;
          const tabsRect = tablist ? tablist.getBoundingClientRect() : null;
          const allThreadsVisible = tablist && tabsRect
            ? Array.from(tablist.querySelectorAll('[role="tab"]')).every((tab) => {
                const tr = tab.getBoundingClientRect();
                return tr.right <= tabsRect.right + 1 && tr.left >= tabsRect.left - 1;
              })
            : false;
          return {
            found: true,
            hidden: menu.hidden,
            display: st.display,
            height: r.height,
            inViewport:
              r.top >= 0 &&
              r.left >= 0 &&
              r.right <= window.innerWidth + 1 &&
              r.bottom <= window.innerHeight + 1,
            simpleModeVisible: Boolean(sr && sr.height >= 20 && sr.bottom <= window.innerHeight + 1),
            nonTabChildren,
            allThreadsVisible,
          };
        });
        t.eq("shell-contract", "overflow-menu-present", overflowProbe.found, true);
        t.eq("shell-contract", "overflow-menu-open", overflowProbe.hidden, false);
        t.gte("shell-contract", "overflow-menu-height>40", overflowProbe.height, 41);
        t.eq("shell-contract", "overflow-menu-unclipped-in-viewport", overflowProbe.inViewport, true);
        t.eq("shell-contract", "overflow-simple-mode-visible", overflowProbe.simpleModeVisible, true);
        t.eq("shell-contract", "threads-tablist-only-tab-children", overflowProbe.nonTabChildren, 0);
        t.eq("shell-contract", "threads-tabs-fit-1440px-unclipped", overflowProbe.allThreadsVisible, true);
        await page.keyboard.press("Escape");
        t.eq(
          "shell-contract",
          "overflow-menu-closes-on-escape",
          await page.evaluate(() => Boolean(document.getElementById("hs-overflow-menu")?.hidden)),
          true,
        );

        // Issue #134 singular panel + Side Panel grouping + OpenCode strict styling audit
        const pr134Probe = await page.evaluate(() => {
          const canvasPanel = document.getElementById("canvas-panel");
          const inspectorPanel = document.getElementById("inspector-panel");
          const authorBar = document.querySelector(".nl-author-bar");
          const canvasToolbar = document.querySelector(".canvas-toolbar");
          const presetChips = document.getElementById("preset-chips");
          const svgStage = document.getElementById("svg-stage");
          const stepper = document.querySelector(".stepper-dock");
          const liveness = document.getElementById("liveness-badge");
          const tt0 = document.querySelector('[data-testid="tt-step-0"]');

          const parsePx = (v) => Number.parseFloat(String(v || "0")) || 0;
          const stepperCs = stepper ? getComputedStyle(stepper) : null;
          const stageCs = svgStage ? getComputedStyle(svgStage) : null;
          const livenessCs = liveness ? getComputedStyle(liveness) : null;
          const tt0Cs = tt0 ? getComputedStyle(tt0) : null;
          const presetChipsCs = presetChips ? getComputedStyle(presetChips) : null;

          const transportVisible = ["btn-icon-record", "btn-icon-pause", "btn-icon-debug", "btn-icon-run"].every((id) => {
            const node = document.getElementById(id);
            if (!node) return false;
            const r = node.getBoundingClientRect();
            const cs = getComputedStyle(node);
            return cs.display !== "none" && cs.visibility !== "hidden" && r.width >= 20 && r.height >= 20 && Boolean(node.querySelector("svg"));
          });

          const pillOffenders = [];
          for (const node of Array.from(document.querySelectorAll("button, .btn, .hs-c4-crumb, .hs-thread-proj-count, .hs-paused-badge, .hs-status-badge, .liveness-badge, .stepper-dock .chip, .status-pill"))) {
            const r = node.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            const cs = getComputedStyle(node);
            if (cs.display === "none" || cs.visibility === "hidden") continue;
            const rad = parsePx(cs.borderTopLeftRadius);
            if (rad > 8) pillOffenders.push(`${node.tagName}#${node.id || node.className}:r=${rad}`);
          }

          return {
            authorInInspector: Boolean(inspectorPanel && authorBar && inspectorPanel.contains(authorBar) && !canvasPanel?.contains(authorBar)),
            toolbarInInspector: Boolean(inspectorPanel && canvasToolbar && inspectorPanel.contains(canvasToolbar) && !canvasPanel?.contains(canvasToolbar)),
            presetChipsHidden: Boolean(presetChipsCs && presetChipsCs.display === "none"),
            stageHeight: svgStage ? Math.round(svgStage.getBoundingClientRect().height) : 0,
            stageNoBorder: Boolean(stageCs && parsePx(stageCs.borderTopWidth) === 0 && parsePx(stageCs.borderRadius) === 0),
            stepperFused: Boolean(
              stepperCs &&
              parsePx(stepperCs.borderTopWidth) === 1 &&
              parsePx(stepperCs.borderLeftWidth) === 0 &&
              parsePx(stepperCs.borderRightWidth) === 0 &&
              parsePx(stepperCs.borderBottomWidth) === 0 &&
              parsePx(stepperCs.borderRadius) === 0,
            ),
            livenessFlatIndicator: Boolean(livenessCs && parsePx(livenessCs.borderTopWidth) === 0 && parsePx(livenessCs.borderRadius) === 0 && livenessCs.cursor === "default"),
            tt0FlatCurrent: Boolean(tt0Cs && parsePx(tt0Cs.borderTopWidth) === 0 && parsePx(tt0Cs.borderRadius) === 0 && tt0Cs.cursor === "default"),
            transportVisible,
            outerGroupPresent: Boolean(document.querySelector(".hs-sp-outer-group")),
            pillOffenders,
          };
        });
        t.eq("issue-134", "author-bar-in-inspector-not-canvas", pr134Probe.authorInInspector, true);
        t.eq("issue-134", "canvas-toolbar-in-inspector-not-canvas", pr134Probe.toolbarInInspector, true);
        t.eq("issue-134", "preset-chips-visually-hidden", pr134Probe.presetChipsHidden, true);
        t.gte("issue-134", "svg-stage-height>=520", pr134Probe.stageHeight, 520);
        t.eq("issue-134", "svg-stage-borderless-flush", pr134Probe.stageNoBorder, true);
        t.eq("issue-134", "stepper-dock-fused-single-hairline", pr134Probe.stepperFused, true);
        t.eq("issue-134", "liveness-badge-flat-indicator", pr134Probe.livenessFlatIndicator, true);
        t.eq("issue-134", "time-travel-current-flat-indicator", pr134Probe.tt0FlatCurrent, true);
        t.eq("issue-134", "all-4-transport-icons-visible", pr134Probe.transportVisible, true);
        t.eq("issue-134", "sidepanel-outer-group-container", pr134Probe.outerGroupPresent, true);
        t.eq("issue-134", "zero-rounded-999px-chrome-pills", pr134Probe.pillOffenders.length, 0);

        // Verify unified grouped machine selector categories (Deterministic / Non-Deterministic / Turing / Saved / Live)
        await page.click('[data-testid="hs-machine-picker-btn"]');
        await page.waitForSelector('[data-testid="hs-machine-flyout"]', { state: "visible", timeout: 5_000 });
        const flyoutCats = await page.evaluate(() => {
          const fly = document.getElementById("hs-machine-flyout");
          if (!fly) return { found: false, cats: [] };
          const r = fly.getBoundingClientRect();
          return {
            found: true,
            inViewport: r.top >= 0 && r.left >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
            cats: Array.from(fly.querySelectorAll(".hs-machine-cat-btn")).map((b) => (b.textContent || "").trim()),
          };
        });
        t.eq("issue-134", "machine-flyout-in-viewport", flyoutCats.inViewport, true);
        t.contains("issue-134", "flyout-has-deterministic", flyoutCats.cats.join("|"), "Deterministic");
        t.contains("issue-134", "flyout-has-non-deterministic", flyoutCats.cats.join("|"), "Non-Deterministic");
        t.contains("issue-134", "flyout-has-turing", flyoutCats.cats.join("|"), "Turing");
        t.contains("issue-134", "flyout-has-saved", flyoutCats.cats.join("|"), "Saved / Live");

        // #155: Accordion category toggles must expand in place without closing #hs-machine-flyout
        await page.click('[data-testid="hs-machine-cat-saved"]');
        const afterSavedToggle = await page.evaluate(() => {
          const fly = document.getElementById("hs-machine-flyout");
          const catBtn = document.querySelector('[data-testid="hs-machine-cat-saved"]');
          const list = catBtn ? catBtn.nextElementSibling : null;
          const activeSavedTags = list
            ? Array.from(list.querySelectorAll(".hs-machine-item-tag")).filter((el) => el.textContent?.trim() === "Active").length
            : -1;
          const activePresetItems = Array.from(
            fly.querySelectorAll('[data-hs-cat="deterministic"] .hs-machine-item.is-active, [data-hs-cat="non-deterministic"] [data-testid^="hs-machine-item-"].is-active, [data-hs-cat="turing"] [data-testid^="hs-machine-item-"].is-active'),
          ).filter((el) => !el.getAttribute("data-testid")?.includes("item-kind-")).length;
          return {
            flyVisible: Boolean(fly && !fly.hidden && getComputedStyle(fly).display !== "none"),
            ariaExpanded: catBtn ? catBtn.getAttribute("aria-expanded") : null,
            listHidden: list ? Boolean(list.hidden) : null,
            activeSavedTags,
            activePresetItems,
          };
        });
        t.eq("issue-155", "saved-accordion-keeps-flyout-open", afterSavedToggle.flyVisible, true);
        t.eq("issue-155", "saved-accordion-expanded", afterSavedToggle.ariaExpanded, "true");
        t.eq("issue-155", "saved-accordion-list-visible", afterSavedToggle.listHidden, false);
        t.eq(
          "issue-155",
          "saved-no-duplicate-active-with-preset",
          afterSavedToggle.activePresetItems > 0
            ? afterSavedToggle.activeSavedTags === 0
            : afterSavedToggle.activeSavedTags <= 1,
          true,
        );

        await page.click('[data-testid="hs-machine-cat-non-deterministic"]');
        const afterNdToggle = await page.evaluate(() => {
          const fly = document.getElementById("hs-machine-flyout");
          const catBtn = document.querySelector('[data-testid="hs-machine-cat-non-deterministic"]');
          return {
            flyVisible: Boolean(fly && !fly.hidden && getComputedStyle(fly).display !== "none"),
            ariaExpanded: catBtn ? catBtn.getAttribute("aria-expanded") : null,
          };
        });
        t.eq("issue-155", "nondet-accordion-keeps-flyout-open", afterNdToggle.flyVisible, true);
        t.eq("issue-155", "nondet-accordion-expanded", afterNdToggle.ariaExpanded, "true");

        await page.click('[data-testid="hs-machine-cat-deterministic"]');
        await page.keyboard.press("Escape");
      }

      // 3B. SVG Edge-Pill, State-Node, State-Label, BP-Chip & Edge-Badge Collision Matrix across presets
      const defaultCollision = await collectSvgCollisions(page, "default", "Default Active Automaton");
      diagnostics.svgCollisionDiagnostics.push(defaultCollision);
      t.gte("svg-collisions", "default:nodes>=4", defaultCollision.totalNodes, 4);
      t.gte("svg-collisions", "default:pills>=4", defaultCollision.totalPills, 4);
      if (opts.profile === "hollow-shell") {
        t.eq("svg-collisions", "default:zero-pill-node-overlaps", defaultCollision.pillNodeOverlaps, 0);
        t.eq("svg-collisions", "default:zero-pill-pill-overlaps", defaultCollision.pillPillOverlaps, 0);
        t.eq("svg-collisions", "default:zero-pill-label-overlaps", defaultCollision.pillLabelOverlaps, 0);
        t.eq("svg-collisions", "default:zero-pill-badge-overlaps", defaultCollision.pillBadgeOverlaps, 0);
        t.eq("svg-collisions", "default:zero-pill-bp-chip-overlaps", defaultCollision.pillBpChipOverlaps, 0);
        t.eq("svg-collisions", "default:zero-badge-badge-overlaps", defaultCollision.badgeBadgeOverlaps, 0);
        t.eq("svg-collisions", "default:zero-badge-node-overlaps", defaultCollision.badgeNodeOverlaps, 0);
        t.eq("svg-collisions", "default:zero-pill-ellipsis", defaultCollision.pillEllipsisTruncations, 0);
        t.eq("svg-collisions", "default:zero-out-of-svg-bounds", defaultCollision.outOfSvgBoundsCount, 0);
      }

      const presetButtons = await page.evaluate(() =>
        Array.from(document.querySelectorAll('#preset-chips button[data-testid^="preset-"]')).map((b) => ({
          testId: b.getAttribute("data-testid"),
          text: (b.textContent || "").trim(),
        })),
      );
      t.gte("presets", "preset-catalog-count>=5", presetButtons.length, 5);

      for (const pb of presetButtons) {
        if (useMachineFlyout) {
          const presetKey = pb.testId.slice("preset-".length);
          await page.click('[data-testid="hs-machine-picker-btn"]');
          await page.waitForSelector('[data-testid="hs-machine-flyout"]', { state: "visible", timeout: 5_000 });
          await page.click(`[data-testid="hs-machine-item-${presetKey}"]`);
        } else {
          await page.click(`[data-testid="${pb.testId}"]`);
        }
        await waitForUiCondition(
          page,
          (tid) => {
            const btn = document.querySelector(`[data-testid="${tid}"]`);
            return Boolean(btn && btn.classList.contains("is-active"));
          },
          pb.testId,
        );
        await page.waitForSelector(".automaton-svg .svg-node", { timeout: 5000 });

        const col = await collectSvgCollisions(page, pb.testId, pb.text);
        diagnostics.svgCollisionDiagnostics.push(col);
        t.gte("svg-collisions", `${pb.testId}:nodes>=4`, col.totalNodes, 4);
        t.gte("svg-collisions", `${pb.testId}:pills>=4`, col.totalPills, 4);

        const liveText = await page.textContent('[data-testid="liveness-badge"]');
        t.contains("presets", `${pb.testId}:deadlock-free`, liveText || "", "Deadlock-Free");
        const presetRows = await page.evaluate(() => ({
          tRows: document.querySelectorAll("#transition-table-wrap tbody tr").length,
          oRows: document.querySelectorAll("#output-table-wrap tbody tr").length,
          outChips: document.querySelectorAll("#outgoing-chips button").length,
        }));
        t.eq("presets", `${pb.testId}:transition-rows==nodes`, presetRows.tRows, col.totalNodes);
        t.eq("presets", `${pb.testId}:output-rows==nodes`, presetRows.oRows, col.totalNodes);
        t.gte("presets", `${pb.testId}:outgoing-chips>=1`, presetRows.outChips, 1);

        if (opts.profile === "hollow-shell") {
          t.eq("svg-collisions", `${pb.testId}:zero-pill-node-overlaps`, col.pillNodeOverlaps, 0);
          t.eq("svg-collisions", `${pb.testId}:zero-pill-pill-overlaps`, col.pillPillOverlaps, 0);
          t.eq("svg-collisions", `${pb.testId}:zero-pill-label-overlaps`, col.pillLabelOverlaps, 0);
          t.eq("svg-collisions", `${pb.testId}:zero-pill-badge-overlaps`, col.pillBadgeOverlaps, 0);
          t.eq("svg-collisions", `${pb.testId}:zero-pill-bp-chip-overlaps`, col.pillBpChipOverlaps, 0);
          t.eq("svg-collisions", `${pb.testId}:zero-badge-badge-overlaps`, col.badgeBadgeOverlaps, 0);
          t.eq("svg-collisions", `${pb.testId}:zero-badge-node-overlaps`, col.badgeNodeOverlaps, 0);
          t.eq("svg-collisions", `${pb.testId}:zero-pill-ellipsis`, col.pillEllipsisTruncations, 0);
          t.eq("svg-collisions", `${pb.testId}:zero-out-of-svg-bounds`, col.outOfSvgBoundsCount, 0);
        }
      }

    // 3C. Moore Machine B Deterministic Stepping & Moore Output Table Verification
    if (useMachineFlyout) {
      await page.click('[data-testid="hs-machine-picker-btn"]');
      await page.waitForSelector('[data-testid="hs-machine-flyout"]', { state: "visible", timeout: 5_000 });
      await page.click('[data-testid="hs-machine-item-moore-machine-b"]');
    } else {
      await page.click('[data-testid="preset-moore-machine-b"]');
    }
    await waitForUiCondition(
      page,
      () => (document.querySelector('[data-testid="active-state-pill"]')?.textContent || "").includes("Q4"),
    );
    t.contains("moore-b", "initial-state-Q4", (await page.textContent('[data-testid="active-state-pill"]')) || "", "Q4");
    t.contains("moore-b", "step-0", (await page.textContent('[data-testid="step-counter"]')) || "", "Step 0");

    const mooreSequence = [
      { event: "0", to: "Q2", step: "Step 1", output: "1" },
      { event: "0", to: "Q1", step: "Step 2", output: "0" },
      { event: "1", to: "Q3", step: "Step 3", output: "0" },
      { event: "1", to: "Q2", step: "Step 4", output: "1" },
    ];
    for (const s of mooreSequence) {
      const chip = page.locator(`#outgoing-chips button:has-text("${s.event} → ${s.to}")`).first();
      t.eq("moore-b", `outgoing-chip-${s.event}->${s.to}-visible`, await chip.isVisible(), true);
      await chip.click();
      await waitForUiCondition(
        page,
        (expectedStep) =>
          (document.querySelector('[data-testid="step-counter"]')?.textContent || "").includes(expectedStep),
        s.step,
      );
      t.contains("moore-b", `active-pill-${s.to}`, (await page.textContent('[data-testid="active-state-pill"]')) || "", s.to);
      t.contains("moore-b", `counter-${s.step}`, (await page.textContent('[data-testid="step-counter"]')) || "", s.step);
      const activeOut = await page.textContent("#output-table-wrap tr.is-active td:last-child");
      t.contains("moore-b", `moore-output-${s.to}=${s.output}`, activeOut || "", s.output);
    }

    // 3D. Time-Travel Scrubbing & Keyboard Controls (Space, F, R)
    await page.click('[data-testid="tt-step-2"]');
    await waitForUiCondition(
      page,
      () => (document.querySelector('[data-testid="step-counter"]')?.textContent || "").includes("Step 2"),
    );
    t.contains("time-travel", "tt-step-2->Q1", (await page.textContent('[data-testid="active-state-pill"]')) || "", "Q1");
    t.contains("time-travel", "tt-step-2->Step 2", (await page.textContent('[data-testid="step-counter"]')) || "", "Step 2");

    await page.click('[data-testid="btn-step-back"]');
    await waitForUiCondition(
      page,
      () => (document.querySelector('[data-testid="step-counter"]')?.textContent || "").includes("Step 1"),
    );
    t.contains("time-travel", "btn-step-back->Step 1", (await page.textContent('[data-testid="step-counter"]')) || "", "Step 1");

    await page.keyboard.press("f");
    await waitForUiCondition(
      page,
      () => (document.querySelector('[data-testid="frozen-badge"]')?.textContent || "").includes("Frozen"),
    );
    t.contains("controls", "freeze-F->Frozen", (await page.textContent('[data-testid="frozen-badge"]')) || "", "Frozen");
    t.eq("controls", "btn-step-disabled-when-frozen", await page.isDisabled('[data-testid="btn-step"]'), true);

    await page.keyboard.press("f");
    await waitForUiCondition(
      page,
      () => (document.querySelector('[data-testid="frozen-badge"]')?.textContent || "").includes("Live"),
    );
    t.contains("controls", "resume-F->Live", (await page.textContent('[data-testid="frozen-badge"]')) || "", "Live");

    await page.keyboard.press("r");
    await waitForUiCondition(
      page,
      () => (document.querySelector('[data-testid="step-counter"]')?.textContent || "").includes("Step 0"),
    );
    t.contains("controls", "reset-R->Step 0", (await page.textContent('[data-testid="step-counter"]')) || "", "Step 0");
    t.contains("controls", "reset-R->Q4", (await page.textContent('[data-testid="active-state-pill"]')) || "", "Q4");

    await page.keyboard.press("Space");
    await waitForUiCondition(
      page,
      () => (document.querySelector('[data-testid="step-counter"]')?.textContent || "").includes("Step 1"),
    );
    t.contains("controls", "space-step->Step 1", (await page.textContent('[data-testid="step-counter"]')) || "", "Step 1");

    // 3E. Breakpoint Toggle on SVG Edge Pill + Record/Pause/Debug/Run Icons
    const firstPill = page.locator('[data-testid^="edge-pill-"]').first();
    const firstPillTestId = await firstPill.getAttribute("data-testid");
    await firstPill.click();
    await waitForUiCondition(
      page,
      (tid) => Boolean(document.querySelector(`[data-testid="${tid}"]`)?.classList.contains("is-bp")),
      firstPillTestId,
    );
    t.contains("breakpoints", "edge-pill-bp-set", (await firstPill.getAttribute("class")) || "", "is-bp");
    await firstPill.click();
    await waitForUiCondition(
      page,
      (tid) => !document.querySelector(`[data-testid="${tid}"]`)?.classList.contains("is-bp"),
      firstPillTestId,
    );

    for (const actionBtn of ["btn-icon-record", "btn-icon-pause", "btn-icon-run", "btn-icon-debug"]) {
      const visibleTransport = await page.evaluate((id) => {
        const btn = document.getElementById(id);
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        const st = getComputedStyle(btn);
        return st.display !== "none" && r.width >= 20 && r.height >= 20;
      }, actionBtn);
      t.record("control-icons", `${actionBtn}-visible`, visibleTransport);
      await page.click(`[data-testid="${actionBtn}"]`);
    }
    await waitForUiCondition(
      page,
      () => document.querySelector('[data-testid="tab-debug"]')?.getAttribute("aria-selected") === "true",
    );
    t.eq("control-icons", "debug-icon-opens-debug-tab", await page.getAttribute('[data-testid="tab-debug"]', "aria-selected"), "true");

    // 3F. OMC Parity, X-Ray & Spec Tabs
    await page.click('[data-testid="tab-omc"]');
    await waitForUiCondition(
      page,
      () => document.querySelector('[data-testid="tab-omc"]')?.getAttribute("aria-selected") === "true",
    );
    t.eq("tabs", "omc-tab-selected", await page.getAttribute('[data-testid="tab-omc"]', "aria-selected"), "true");
    t.gte("tabs", "omc-panel-has-cards", await page.locator("#panel-omc .preset-card, #panel-omc .subcard").count(), 1);

    await page.click('[data-testid="tab-xray"]');
    await waitForUiCondition(
      page,
      () => document.querySelector('[data-testid="tab-xray"]')?.getAttribute("aria-selected") === "true",
    );
    t.eq("tabs", "xray-tab-selected", await page.getAttribute('[data-testid="tab-xray"]', "aria-selected"), "true");

    await page.click('[data-testid="tab-spec"]');
    await waitForUiCondition(
      page,
      () => document.querySelector('[data-testid="tab-spec"]')?.getAttribute("aria-selected") === "true",
    );
    t.eq("tabs", "spec-tab-selected", await page.getAttribute('[data-testid="tab-spec"]', "aria-selected"), "true");
    if (isHollowShellUi) {
      const specText = await page.textContent("#panel-spec");
      t.eq("issue-134", "spec-tab-no-mermaid-copy", (specText || "").includes("Mermaid"), false);
      t.contains("issue-134", "spec-tab-moore-colang-title", specText || "", "State · Moore Colang");
      const specPreText = await page.textContent("#panel-spec pre.code-block");
      t.eq("issue-150", "spec-pre-no-stateDiagram-v2", (specPreText || "").includes("stateDiagram-v2"), false);
      t.contains("issue-150", "spec-pre-colang-machine", specPreText || "", "machine ");
      t.contains("issue-150", "spec-pre-colang-flow", specPreText || "", "flow ");
      t.contains("issue-150", "spec-pre-colang-output", specPreText || "", "output ");
      // Verify classic Q1..Q4 Moore Machine B emits real 0/1 outputs instead of idle/done fallbacks
      const curMachineLabel = ((await page.textContent("#hs-machine-picker-btn")) || "").trim();
      if (/Moore Machine B/i.test(curMachineLabel)) {
        t.contains("issue-150", "spec-pre-moore-b-outputs-0-1", specPreText || "", "outputs [0, 1]");
        t.eq("issue-150", "spec-pre-moore-b-no-idle-fallback", (specPreText || "").includes("output idle"), false);
      }
      const copyBtn = page.locator('#panel-spec button:has-text("Copy State")');
      t.eq("issue-134", "spec-tab-copy-state-button-present", await copyBtn.count(), 1);
      await copyBtn.click();
      await waitForUiCondition(
        page,
        () => (document.getElementById("toast-region")?.textContent || "").includes("Copied State spec") || (document.getElementById("toast-region")?.textContent || "").includes("Clipboard unavailable"),
      );
      const toastText = await page.textContent("#toast-region");
      t.eq("issue-134", "spec-tab-copy-no-mermaid-toast", (toastText || "").includes("Mermaid"), false);
    }

    // 3G. Interactive C4 UI Click-Down / Back-Up Probe (zero false-green: assert genuine breadcrumb transitions)
    if (shellProbe.hasC4Controls) {
      diagnostics.c4UiInteractiveStatus = "interactive-verified";
      const downBtn = page.locator('[data-testid="hs-c4-down"], [data-testid="c4-layer-down"], button[aria-label*="Layer Down"]').first();
      const upBtn = page.locator('[data-testid="hs-c4-up"], [data-testid="c4-layer-up"], button[aria-label*="Layer Up"]').first();
      const breadcrumbSel = '[data-testid="hs-c4-breadcrumbs"], [data-testid="c4-breadcrumb"]';
      const breadcrumb = page.locator(breadcrumbSel).first();

      // Ensure C4 hierarchy hydration completes before reading initial breadcrumb
      await waitForUiCondition(
        page,
        (sel) => ((document.querySelector(sel)?.textContent || "").trim().length > 0),
        breadcrumbSel,
      );
      const startBreadcrumb = ((await breadcrumb.textContent()) || "").trim();
      diagnostics.c4UiLevelsVisited.push(startBreadcrumb);

      // Step up to root if starting deep (e.g. Automaton level), then drill back down
      // Bound covers the full 7-layer C4 lineage (Context > Harness > Thread > Session > Subagent > Automaton > State).
      for (let i = 0; i < 12; i++) {
        if ((await upBtn.count()) > 0 && !(await upBtn.isDisabled())) {
          const prevText = ((await breadcrumb.textContent()) || "").trim();
          await upBtn.click();
          await waitForUiCondition(
            page,
            ({ sel, prev }) => ((document.querySelector(sel)?.textContent || "").trim()) !== prev,
            { sel: breadcrumbSel, prev: prevText },
          );
          const nextText = ((await breadcrumb.textContent()) || "").trim();
          if (nextText && !diagnostics.c4UiLevelsVisited.includes(nextText)) {
            diagnostics.c4UiLevelsVisited.push(nextText);
          }
        }
      }
      const rootBreadcrumb = ((await breadcrumb.textContent()) || "").trim();

      for (let i = 0; i < 12; i++) {
        if ((await downBtn.count()) > 0 && !(await downBtn.isDisabled())) {
          const prevText = ((await breadcrumb.textContent()) || "").trim();
          await downBtn.click();
          await waitForUiCondition(
            page,
            ({ sel, prev }) => ((document.querySelector(sel)?.textContent || "").trim()) !== prev,
            { sel: breadcrumbSel, prev: prevText },
          );
          const nextText = ((await breadcrumb.textContent()) || "").trim();
          if (nextText && !diagnostics.c4UiLevelsVisited.includes(nextText)) {
            diagnostics.c4UiLevelsVisited.push(nextText);
          }
        }
      }
      t.gte("c4-ui", "c4-drilled-down-distinct-levels>=3", diagnostics.c4UiLevelsVisited.length, 3);

      // Jump back to top-level breadcrumb via crumb button or Layer Up
      const crumbCount = await page.locator('[data-testid^="hs-c4-crumb-"], [data-testid^="c4-crumb-"]').count();
      if (crumbCount > 0) {
        await page.locator('[data-testid^="hs-c4-crumb-"], [data-testid^="c4-crumb-"]').first().click();
        await waitForUiCondition(
          page,
          ({ sel, expected }) => ((document.querySelector(sel)?.textContent || "").trim()) === expected,
          { sel: breadcrumbSel, expected: rootBreadcrumb },
        );
      }
      const finalBreadcrumb = ((await breadcrumb.textContent()) || "").trim();
      diagnostics.c4UiReturnedToTop = finalBreadcrumb === rootBreadcrumb;
      t.eq("c4-ui", "c4-returned-to-top-breadcrumb", finalBreadcrumb, rootBreadcrumb);
      const toolbarHiddenWhileZoomedOut = await page.evaluate(() => {
        const tb = document.querySelector(".canvas-toolbar");
        if (!tb) return false;
        const r = tb.getBoundingClientRect();
        return Boolean(tb.hidden) || getComputedStyle(tb).display === "none" || (r.width === 0 && r.height === 0);
      });
      t.eq("c4-ui", "canvas-toolbar-hidden-when-zoomed-out", toolbarHiddenWhileZoomedOut, true);
      t.eq("c4-ui", "c4-ui-zero-errors", mainTel.pageErrors.length, 0);

      // Verify 1-Panel / 2-Panel layout toggle & collapsible Right Side Panel when present
      const btn1Panel = page.locator('[data-testid="hs-btn-1panel"]');
      const btn2Panel = page.locator('[data-testid="hs-btn-2panel"]');
      const btnSideClose = page.locator('[data-testid="hs-sidepanel-close"]');
      const btnSideOpen = page.locator('[data-testid="hs-sidepanel-open-btn"]');
      if ((await btn1Panel.count()) > 0 && (await btn2Panel.count()) > 0) {
        await btn1Panel.click();
        t.eq("hollow-shell", "1-panel-mode-active", await page.evaluate(() => document.documentElement.getAttribute("data-panels")), "1");
        const graphRatio1Panel = await page.evaluate(() => {
          const r = document.getElementById("canvas-panel")?.getBoundingClientRect();
          return r ? r.width / window.innerWidth : 0;
        });
        t.gte("hollow-shell", "graph-full-width-1panel>=0.90", graphRatio1Panel, 0.9);
        if ((await btnSideOpen.count()) > 0) {
          await btnSideOpen.click();
          t.eq("hollow-shell", "sidepanel-open-expands-to-2panel", await page.evaluate(() => document.documentElement.getAttribute("data-panels")), "2");
        } else {
          await btn2Panel.click();
        }
        t.eq("hollow-shell", "2-panel-mode-active", await page.evaluate(() => document.documentElement.getAttribute("data-panels")), "2");
        if ((await btnSideClose.count()) > 0) {
          await btnSideClose.click();
          t.eq("hollow-shell", "sidepanel-close-collapses-to-1panel", await page.evaluate(() => document.documentElement.getAttribute("data-panels")), "1");
          await btn2Panel.click();
        }
      }
    }

    await page.goto(`${servers.debuggerUrl}/?theme=light`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".automaton-svg .svg-node", { timeout: 10_000 });
    const authorToggle3h = page.locator('[data-testid="hs-btn-author-toggle"]');
    if ((await authorToggle3h.count()) > 0 && (await authorToggle3h.getAttribute("aria-expanded")) === "false") {
      await authorToggle3h.click();
      await page.waitForSelector('[data-testid="canvas-toolbar"]', { state: "visible", timeout: 5_000 });
    }
    t.eq(
      "c4-ui",
      "canvas-toolbar-visible-back-on-automaton",
      await page.evaluate(() => {
        const tb = document.querySelector(".canvas-toolbar");
        return Boolean(tb && !tb.hidden && tb.getBoundingClientRect().height > 0);
      }),
      true,
    );

    // 3G-2. Real pointer drag of a state node: no TDZ ReferenceError, pencil filter suppressed, transform moves
    const dragTarget = page.locator(".automaton-svg .svg-node").first();
    if ((await dragTarget.count()) > 0) {
      const dragBox = await dragTarget.boundingBox();
      const beforeTransform = await dragTarget.evaluate((el) => el.getAttribute("transform") || "");
      const pageErrorsBeforeDrag = mainTel.pageErrors.length;
      if (dragBox && dragBox.width > 0 && dragBox.height > 0) {
        const cx = dragBox.x + dragBox.width / 2;
        const cy = dragBox.y + dragBox.height / 2;
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + 42, cy + 24, { steps: 6 });
        const midDrag = await page.evaluate(() => {
          const node = document.querySelector(".automaton-svg .svg-node.is-dragging");
          const filteredEdges = Array.from(document.querySelectorAll(".automaton-svg .svg-edge-path")).filter((el) => el.hasAttribute("filter")).length;
          return { dragging: Boolean(node), filteredEdges };
        });
        t.eq("canvas-drag", "node-drag-active-class", midDrag.dragging, true);
        t.eq("canvas-drag", "pencil-filter-suppressed-during-drag", midDrag.filteredEdges, 0);
        await page.mouse.up();
        const afterTransform = await dragTarget.evaluate((el) => el.getAttribute("transform") || "");
        t.record("canvas-drag", "node-moved-on-drag", afterTransform !== beforeTransform, `${beforeTransform} -> ${afterTransform}`);
        t.eq("canvas-drag", "zero-page-errors-after-drag", mainTel.pageErrors.length - pageErrorsBeforeDrag, 0);
      }
    }

    // 3H. Command Palette (Ctrl+K), Canvas Style Toggle, Auto Layout & Add State Dialog
    await page.click('[data-testid="btn-cmdk"]');
    await page.waitForSelector('[data-testid="cmdk-dialog"][open]', { timeout: 5000 });
    t.gte("ui-dialogs", "cmdk-items>=8", await page.locator('#cmdk-list button').count(), 8);
    await page.fill('[data-testid="cmdk-search"]', "Moore");
    t.gte("ui-dialogs", "cmdk-filtered-moore>=1", await page.locator('#cmdk-list button').count(), 1);
    if (isHollowShellUi) {
      await page.fill('[data-testid="cmdk-search"]', "zzznomatch99999");
      await page.waitForSelector('[data-testid="hs-cmdk-empty"]', { timeout: 3000 });
      t.contains(
        "issue-158",
        "cmdk-empty-state-copy",
        (await page.textContent('[data-testid="hs-cmdk-empty"]')) || "",
        "No matching states, commands, or machines",
      );
      await page.keyboard.press("Escape");
      await waitForUiCondition(page, () => !document.querySelector('[data-testid="cmdk-dialog"]')?.hasAttribute("open"));
      t.eq("issue-158", "cmdk-esc-closes-nonempty", await page.evaluate(() => document.getElementById("cmdk-dialog")?.open === true), false);
      t.eq("issue-158", "cmdk-esc-restores-focus", await page.evaluate(() => document.activeElement?.id || ""), "btn-cmdk");
      // Verify document hotkeys are immediately unblocked after Escape
      const themeBefore = await page.evaluate(() => document.documentElement.getAttribute("data-theme") || "dark");
      await page.keyboard.press("t");
      const themeAfter = await page.evaluate(() => document.documentElement.getAttribute("data-theme") || "dark");
      t.eq("issue-158", "hotkey-t-unblocked-after-esc", themeAfter !== themeBefore, true);
      await page.keyboard.press("t");
    } else {
      await page.click('[data-testid="cmdk-close"]');
      await waitForUiCondition(page, () => !document.querySelector('[data-testid="cmdk-dialog"]')?.hasAttribute("open"));
    }

    await page.click('[data-testid="btn-canvas-style"]');
    t.eq("controls", "canvas-style-ink-pressed-false", await page.getAttribute('[data-testid="btn-canvas-style"]', "aria-pressed"), "false");
    await page.click('[data-testid="btn-canvas-style"]');
    t.eq("controls", "canvas-style-hatch-pressed-true", await page.getAttribute('[data-testid="btn-canvas-style"]', "aria-pressed"), "true");

    await page.click('[data-testid="btn-add-state"]');
    await page.waitForSelector('[data-testid="graph-dialog"][open]', { timeout: 5000 });
    t.gte("ui-dialogs", "graph-dialog-selects>=3", await page.locator('#graph-dialog-fields select').count(), 3);
    await page.click("#graph-dialog-cancel");
    await waitForUiCondition(page, () => !document.querySelector('[data-testid="graph-dialog"]')?.hasAttribute("open"));

    if (mainTel.cspIpv6Warnings.length > 0) {
      diagnostics.cspIpv6HeaderWarningCount += mainTel.cspIpv6Warnings.length;
    }
    t.eq("main-page", "zero-external-requests", mainBlockedExternal.length, 0);
    t.eq("main-page", "zero-app-console-errors", mainTel.consoleErrors.length, 0);
    t.eq("main-page", "zero-page-errors", mainTel.pageErrors.length, 0);
    } finally {
      await mainCtx.close();
    }

    // =========================================================================
    // 3D. SameSite=Strict loopback session cookie pairing (no Authorization header)
    // =========================================================================
    if (opts.profile === "hollow-shell" || detectedHollowShellUi) {
      // Dedicated Cycle 1 P1 regression context (#156 C4 thread hydration, #157 Hook Dry-Run, #159 Responsive #hs-c4-bar)
      const p1Ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        await installLoopbackRouteGuard(p1Ctx);
        const p1Page = await p1Ctx.newPage();
        const p1Tel = attachPageTelemetry(p1Page);
        await p1Page.route("**/api/c4/tree?mode=full", async (route) => {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ok: true,
              root: {
                id: "c4:root",
                level: "context",
                name: "Context",
                children: [
                  {
                    id: "c4:thread:repro1",
                    level: "thread",
                    name: "thread-repro1",
                    metadata: { threadId: "thread-repro1", linkedProjects: ["proj"] },
                    children: [
                      {
                        id: "c4:session:s1",
                        level: "session",
                        name: "frontend-engineer",
                        metadata: { sessionId: "s1" },
                        children: [
                          { id: "c4:automaton:a1", level: "automaton", name: "Automaton", children: [] },
                        ],
                      },
                    ],
                  },
                ],
              },
            }),
          });
        });

        await p1Page.goto(`${servers.debuggerUrl}/?panels=2&theme=dark`, { waitUntil: "domcontentloaded" });
        await waitForUiCondition(
          p1Page,
          () => (document.querySelector('[data-testid="hs-threads-strip"]')?.textContent || "").includes("thread-repro1"),
        );
        t.contains(
          "issue-156",
          "c4-thread-hydration-updates-tabs",
          (await p1Page.textContent('[data-testid="hs-threads-strip"]')) || "",
          "thread-repro1",
        );
        t.contains(
          "issue-156",
          "c4-thread-hydration-updates-breadcrumbs",
          (await p1Page.textContent('[data-testid="hs-c4-breadcrumbs"]')) || "",
          "Automaton",
        );

        // #159: Zero clipped Automaton crumb & zero Author/control clipping across 1440, 1280, 768, 390
        for (const vp of [
          { width: 1440, height: 900, panels: "1" },
          { width: 1440, height: 900, panels: "2" },
          { width: 1280, height: 800, panels: "2" },
          { width: 768, height: 1024, panels: "2" },
          { width: 390, height: 844, panels: "2" },
          { width: 390, height: 844, panels: "1" },
        ]) {
          await p1Page.setViewportSize({ width: vp.width, height: vp.height });
          await p1Page.evaluate((p) => document.documentElement.setAttribute("data-panels", p), vp.panels);
          await p1Page.waitForTimeout(80);
          const layout = await p1Page.evaluate(() => {
            const bar = document.getElementById("hs-c4-bar");
            const panel = document.getElementById("canvas-panel");
            const nav = document.querySelector(".hs-c4-breadcrumbs");
            const curCrumb = document.querySelector(".hs-c4-crumb.is-current");
            const picker = document.getElementById("hs-machine-picker-btn");
            const author = document.getElementById("hs-btn-author-toggle");
            const spToggle = document.getElementById("hs-single-sidepanel");
            const spOpen = document.getElementById("hs-sidepanel-open-btn");
            const barR = bar ? bar.getBoundingClientRect() : null;
            const panelR = panel ? panel.getBoundingClientRect() : null;
            const navR = nav ? nav.getBoundingClientRect() : null;
            const curR = curCrumb ? curCrumb.getBoundingClientRect() : null;
            const pickerR = picker ? picker.getBoundingClientRect() : null;
            const authorR = author ? author.getBoundingClientRect() : null;
            const overlaps = (a, b) => Boolean(a && b && a.width > 0 && b.width > 0 && !(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1));
            const insidePanel = (r) => Boolean(r && panelR && r.width > 0 && r.left >= panelR.left - 2 && r.right <= panelR.right + 2);
            return {
              barOverflow: bar ? bar.scrollWidth - bar.clientWidth : 0,
              crumbText: curCrumb ? (curCrumb.textContent || "").trim() : "",
              crumbReadable: Boolean(curR && navR && curR.right <= navR.right + 2 && curR.left >= navR.left - 2),
              crumbPickerOverlap: overlaps(navR, pickerR),
              pickerInside: insidePanel(pickerR),
              authorInside: insidePanel(authorR),
              spToggleVisible:
                spToggle && spToggle.parentElement && getComputedStyle(spToggle.parentElement).display !== "none" && getComputedStyle(spToggle).display !== "none"
                  ? insidePanel(spToggle.getBoundingClientRect())
                  : true,
              spOpenVisible: spOpen && getComputedStyle(spOpen).display !== "none" ? insidePanel(spOpen.getBoundingClientRect()) : true,
              barInsideViewport: Boolean(barR && barR.right <= window.innerWidth + 2),
            };
          });
          const tag = `${vp.width}x${vp.height}-p${vp.panels}`;
          t.eq("issue-159", `${tag}:bar-no-hidden-overflow`, layout.barOverflow <= 2, true);
          t.eq("issue-159", `${tag}:crumb-no-picker-overlap`, layout.crumbPickerOverlap, false);
          t.eq("issue-159", `${tag}:picker-inside-panel`, layout.pickerInside, true);
          t.eq("issue-159", `${tag}:author-inside-panel`, layout.authorInside, true);
          t.eq("issue-159", `${tag}:sp-toggle-inside`, layout.spToggleVisible, true);
          t.eq("issue-159", `${tag}:sp-open-inside`, layout.spOpenVisible, true);
          t.eq("issue-159", `${tag}:bar-in-viewport`, layout.barInsideViewport, true);
          if (vp.width >= 1280) {
            t.eq("issue-159", `${tag}:automaton-crumb-readable`, layout.crumbReadable, true);
          }
        }

        // #157: Default Hook Dry-Run succeeds HTTP 200; unallowlisted hook returns HTTP 403 inline with zero pageerror
        await p1Page.setViewportSize({ width: 1440, height: 900 });
        await p1Page.evaluate(() => document.documentElement.setAttribute("data-panels", "2"));
        await p1Page.click('[data-testid="tab-debug"]');
        await p1Page.waitForSelector('#panel-debug select[aria-label="Hook command"]', { timeout: 5000 });
        const defaultHookCmd = await p1Page.locator('#panel-debug select[aria-label="Hook command"]').inputValue();
        t.eq("issue-157", "default-hook-cmd-aligned", defaultHookCmd, "bun debugger-service/hooks/claude-reverse-hook.mjs");

        const [okRes] = await Promise.all([
          p1Page.waitForResponse((r) => r.url().includes("/api/hooks/dry-run") && r.request().method() === "POST"),
          p1Page.click('#panel-debug button:has-text("Run Hook Dry-Run")'),
        ]);
        t.eq("issue-157", "default-hook-dry-run-200", okRes.status(), 200);
        await p1Page.waitForSelector('[data-testid="hs-hook-dry-run-result"]', { timeout: 8000 });

        await p1Page.locator('#panel-debug select[aria-label="Hook command"]').selectOption("bun plugins/omc-automaton-ide/hooks/ralph-stop-gate.mjs");
        const [errRes] = await Promise.all([
          p1Page.waitForResponse((r) => r.url().includes("/api/hooks/dry-run") && r.request().method() === "POST"),
          p1Page.click('#panel-debug button:has-text("Run Hook Dry-Run")'),
        ]);
        t.eq("issue-157", "unallowlisted-hook-dry-run-403", errRes.status(), 403);
        await p1Page.waitForSelector('[data-testid="hs-hook-dry-run-error"]', { timeout: 5000 });
        t.eq("issue-157", "zero-page-errors-after-hooks-and-c4", p1Tel.pageErrors.length, 0);
      } finally {
        await p1Ctx.close();
      }
    }

    {
      const cookieCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        const cookieBlocked = await installLoopbackRouteGuard(cookieCtx);
        const cookiePage = await cookieCtx.newPage();
        const cookieTel = attachPageTelemetry(cookiePage);
        await cookiePage.goto(`${servers.debuggerUrl}/?panels=2&theme=light`, { waitUntil: "domcontentloaded" });
        await cookiePage.click('[data-testid="hs-btn-more"]');
        await cookiePage.waitForSelector("#hs-btn-simple-mode", { state: "visible", timeout: 10_000 });
        const cookieState = await cookiePage.evaluate(() => ({
          readable: document.cookie.includes("moore_session"),
          hasQueryTokenUrl: document.documentElement.outerHTML.includes("?token="),
        }));
        t.eq("cookie-auth", "httponly-cookie-not-readable-by-js", cookieState.readable, false);
        t.eq("cookie-auth", "no-query-token-urls-in-page", cookieState.hasQueryTokenUrl, false);
        const sessionCookie = (await cookieCtx.cookies(servers.debuggerUrl)).find((c) => c.name === "moore_session");
        t.record("cookie-auth", "root-sets-moore-session-cookie", Boolean(sessionCookie));
        t.eq("cookie-auth", "cookie-httponly", sessionCookie?.httpOnly, true);
        t.eq("cookie-auth", "cookie-samesite-strict", sessionCookie?.sameSite, "Strict");
        t.eq("cookie-auth", "cookie-path-root", sessionCookie?.path, "/");
        t.contains("cookie-auth", "simple-mode-starts-off", (await cookiePage.textContent("#hs-btn-simple-mode")) || "", "Off");
        await cookiePage.click("#hs-btn-simple-mode");
        await waitForUiCondition(
          cookiePage,
          () => (document.querySelector("#hs-btn-simple-mode")?.textContent || "").includes("Simple Mode: On"),
        );
        t.contains(
          "cookie-auth",
          "browser-mutation-cookie-only-succeeds",
          (await cookiePage.textContent("#hs-btn-simple-mode")) || "",
          "Simple Mode: On",
        );
        const slo = await cookiePage.evaluate(async () => {
          const res = await fetch("/api/health?slo=1");
          return { status: res.status, body: await res.json() };
        });
        t.eq("cookie-auth", "slo-endpoint-cookie-auth-200", slo.status, 200);
        t.record(
          "cookie-auth",
          "slo-snapshot-buckets-present",
          Boolean(
            slo.body &&
              ["health", "step_c4", "sqlite_ro", "ui_frame"].every(
                (bucket) => typeof slo.body[bucket]?.p95 === "number" && typeof slo.body[bucket]?.count === "number",
              ) &&
              typeof slo.body.sseClients === "number" &&
              typeof slo.body.sseEvictions === "number" &&
              typeof slo.body.zeroToleranceViolations === "number",
          ),
        );
        const noAuthMutation = await fetch(`${servers.debuggerUrl}/api/simple-mode`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: servers.debuggerUrl },
          body: JSON.stringify({ enabled: true }),
        });
        t.eq("cookie-auth", "no-cookie-no-bearer-mutation-401", noAuthMutation.status, 401);
        t.eq("cookie-auth", "zero-external-requests", cookieBlocked.length, 0);
        t.eq("cookie-auth", "zero-console-errors", cookieTel.consoleErrors.length, 0);
        t.eq("cookie-auth", "zero-page-errors", cookieTel.pageErrors.length, 0);
      } finally {
        await cookieCtx.close();
      }
    }

    // =========================================================================
    // 4. Backend API Integration Matrix: C4, Slash BP, Simple+Stealth, OMC, .sm v0
    // =========================================================================
    const c4Levels = await apiJson(servers.debuggerUrl, "/api/c4/levels");
    t.eq("c4-api", "levels-200", c4Levels.status, 200);
    t.eq("c4-api", "levels-count=5", c4Levels.json?.levels?.length, 5);

    const c4Attach = await apiJson(servers.debuggerUrl, "/api/harnesses/debug/attach", {
      method: "POST",
      body: JSON.stringify({ harnessId: "opencode-gui", sessionId: "e2e-c4-ses" }),
    });
    t.eq("c4-api", "attach-session-200", c4Attach.status, 200);

    const c4Tree = await apiJson(servers.debuggerUrl, "/api/c4/tree");
    t.eq("c4-api", "tree-200", c4Tree.status, 200);
    t.eq("c4-api", "tree-root-id", c4Tree.json?.root?.id, "c4:root");
    t.gte("c4-api", "tree-contexts>=5", c4Tree.json?.counts?.context, 5);

    const navDown = await apiJson(servers.debuggerUrl, "/api/c4/navigate", {
      method: "POST",
      body: JSON.stringify({ nodeId: "c4:session:opencode-gui:e2e-c4-ses", direction: "down" }),
    });
    t.eq("c4-api", "navigate-down-ok", navDown.json?.ok, true);
    const navUp = await apiJson(servers.debuggerUrl, "/api/c4/navigate", {
      method: "POST",
      body: JSON.stringify({ nodeId: "c4:session:opencode-gui:e2e-c4-ses", direction: "up" }),
    });
    t.eq("c4-api", "navigate-up-ok", navUp.json?.ok, true);

    const slashAdd = await apiJson(servers.debuggerUrl, "/api/breakpoints/command", {
      method: "POST",
      body: JSON.stringify({ command: "/breakpoint Bash pause e2e-check" }),
    });
    t.eq("slash-bp", "add-200", slashAdd.status, 200);
    t.eq("slash-bp", "rule-pattern", slashAdd.json?.results?.[0]?.rule?.toolPattern, "^Bash$");
    const slashClear = await apiJson(servers.debuggerUrl, "/api/breakpoints/command", {
      method: "POST",
      body: JSON.stringify({ command: "/breakpoint clear" }),
    });
    t.eq("slash-bp", "clear-ok", slashClear.json?.ok, true);

    // 4B-2. Cross-Origin Regression Probe on POST /api/breakpoints/command
    const evilOriginRes = await fetch(servers.debuggerUrl + "/api/breakpoints/command", {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "content-type": "text/plain",
      },
      body: JSON.stringify({ command: "/breakpoint list" }),
    });
    const evilAcao = evilOriginRes.headers.get("access-control-allow-origin") || "";
    diagnostics.crossOriginBreakpointCommandProbe = {
      status: evilOriginRes.status,
      acaoHeader: evilAcao,
      hardened: evilOriginRes.status === 403 && evilAcao !== "*",
    };
    if (opts.profile === "hollow-shell") {
      t.eq("security", "cross-origin-breakpoints-command-403", evilOriginRes.status, 403);
      t.eq("security", "cross-origin-no-wildcard-acao", evilAcao === "*", false);
      t.eq("security", "zero-csp-ipv6-header-warnings", diagnostics.cspIpv6HeaderWarningCount, 0);
    }

    const smEnable = await apiJson(servers.debuggerUrl, "/api/simple-mode", {
      method: "POST",
      body: JSON.stringify({ enabled: true }),
    });
    t.eq("simple-stealth", "simple-mode-enabled", smEnable.json?.simpleMode?.enabled, true);
    t.eq("simple-stealth", "stealth-enabled-by-default", smEnable.json?.stealth?.enabled, true);

    const proof = await apiJson(servers.debuggerUrl, "/api/simple-mode/proof", {
      method: "POST",
      body: JSON.stringify({}),
    });
    t.eq("simple-stealth", "non-detection-proof-ok", proof.json?.ok, true);
    t.eq("simple-stealth", "providerVisibleOutput-continue", proof.json?.providerVisibleOutput?.continue, true);
    t.eq("simple-stealth", "leakedFields-empty", proof.json?.leakedFields?.length, 0);

    const smDisable = await apiJson(servers.debuggerUrl, "/api/simple-mode", {
      method: "POST",
      body: JSON.stringify({ enabled: false }),
    });
    t.eq("simple-stealth", "simple-mode-disabled", smDisable.json?.simpleMode?.enabled, false);

    const omcCat = await apiJson(servers.debuggerUrl, "/api/omc/catalog");
    t.eq("omc-api", "catalog-200", omcCat.status, 200);
    t.gte("omc-api", "presets>=5", omcCat.json?.presets?.length, 5);
    const quals = await apiJson(servers.debuggerUrl, "/api/quals");
    t.eq("omc-api", "quals-200", quals.status, 200);
    t.gte("omc-api", "quals-list>=3", quals.json?.quals?.length, 3);
    const icons = await apiJson(servers.debuggerUrl, "/api/control-icons");
    t.eq("omc-api", "control-icons-200", icons.status, 200);
    const hCaps = await apiJson(servers.debuggerUrl, "/api/moore/harness-capabilities");
    t.eq("omc-api", "harness-capabilities-200", hCaps.status, 200);

    const listAut = await apiJson(servers.debuggerUrl, "/api/automaton/list");
    const activeId = listAut.json?.active?.automatonId;
    t.record("sm-v0", "active-automaton-id-present", Boolean(activeId));

    const exportedSm = await apiJson(servers.debuggerUrl, `/api/automaton/${encodeURIComponent(activeId)}/export.sm`);
    t.eq("sm-v0", "export-sm-200", exportedSm.status, 200);
    t.eq("sm-v0", "export-version=0.1", exportedSm.json?.version, "0.1");
    t.record("sm-v0", "export-identity-64hex", typeof exportedSm.json?.identity === "string" && /^[a-f0-9]{64}$/.test(exportedSm.json.identity));

    const importedSm = await apiJson(servers.debuggerUrl, "/api/automaton/import-sm", {
      method: "POST",
      body: JSON.stringify({ text: exportedSm.json?.sm }),
    });
    t.eq("sm-v0", "import-sm-201", importedSm.status, 201);
    t.eq("sm-v0", "import-roundtrip-sha-match", importedSm.json?.identity, exportedSm.json?.identity);

    const exportedScxml = await apiJson(servers.debuggerUrl, `/api/automaton/${encodeURIComponent(activeId)}/export.scxml`);
    t.eq("sm-v0", "export-scxml-200", exportedScxml.status, 200);
    t.contains("sm-v0", "export-scxml-tag", exportedScxml.json?.scxml || "", "<scxml");

    const coreObjs = await apiJson(servers.debuggerUrl, "/api/moore/core-objects");
    t.eq("omc-api", "core-objects-200", coreObjs.status, 200);
    const defFmts = await apiJson(servers.debuggerUrl, "/api/moore/definition-formats");
    t.eq("omc-api", "definition-formats-200", defFmts.status, 200);
    const forksList = await apiJson(servers.debuggerUrl, "/api/forks");
    t.eq("omc-api", "forks-200", forksList.status, 200);
    const imagesList = await apiJson(servers.debuggerUrl, "/api/images");
    t.eq("omc-api", "images-200", imagesList.status, 200);
    const manifestApi = await apiJson(servers.debuggerUrl, "/api/moore/object-manifest");
    t.eq("omc-api", "object-manifest-200", manifestApi.status, 200);
    t.eq("omc-api", "object-manifest-subobjects=7", manifestApi.json?.subObjects?.length, 7);

    const maliciousSm = await apiJson(servers.debuggerUrl, "/api/automaton/import-sm", {
      method: "POST",
      body: JSON.stringify({
        document: {
          sm: "0.1",
          name: "xss",
          machineKind: "moore",
          initialState: "Q1",
          states: [{ id: "Q1", kind: "initial", output: "0" }],
          transitions: [{ from: "Q1", to: "Q1", event: "0" }],
          eval: "process.exit(1)",
          onclick: "alert(1)",
        },
      }),
    });
    t.eq("sm-v0", "reject-event-handler-400", maliciousSm.status, 400);
    t.eq("sm-v0", "reject-code-FORBIDDEN_EXECUTABLE_KEY", maliciousSm.json?.code, "FORBIDDEN_EXECUTABLE_KEY");

    // =========================================================================
    // 5. Isolated `orchestrators-backlog` Live Panel Across Viewports & Tabs
    // =========================================================================
    const panelVps = [
      { name: "sidepane-380x820", width: 380, height: 820 },
      { name: "tablet-1024x768", width: 1024, height: 768 },
      { name: "desktop-1280x800", width: 1280, height: 800 },
    ];
    for (const vp of panelVps) {
      const pCtx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      try {
        const pBlockedExternal = await installLoopbackRouteGuard(pCtx);
        const pPage = await pCtx.newPage();
        const pTel = attachPageTelemetry(pPage);

        await pPage.goto(servers.panelBootstrapUrl, { waitUntil: "domcontentloaded" });
        await pPage.waitForSelector('[role="treeitem"]', { timeout: 10_000 });

        // Check composer/input visibility & clipping before opening drawers
        const composerProbe = await pPage.evaluate(() => {
          const inp = document.querySelector('textarea, input[placeholder*="Message"], .gobp-composer');
          if (!inp) return { found: false, clipped: false, bottom: 0, innerHeight: window.innerHeight };
          const r = inp.getBoundingClientRect();
          return {
            found: true,
            clipped: r.bottom > window.innerHeight + 2 || r.top < 0,
            bottom: Math.round(r.bottom),
            innerHeight: window.innerHeight,
          };
        });
        diagnostics.composerClippingDiagnostics.push({ viewport: vp.name, ...composerProbe });
        if (opts.profile === "hollow-shell" && composerProbe.found) {
          t.eq("backlog-panel", `${vp.name}:composer-not-clipped`, composerProbe.clipped, false);
        }

        const treeCount = await pPage.locator('[role="treeitem"]').count();
        t.gte("backlog-panel", `${vp.name}:treeitems>=3`, treeCount, 3);

        await pPage.locator('[role="treeitem"]').first().focus();
        await pPage.keyboard.press("ArrowDown");
        const focusedNodeId = await pPage.evaluate(() => document.activeElement?.getAttribute("data-node-id") || "");
        t.record("backlog-panel", `${vp.name}:keyboard-roving-focus`, Boolean(focusedNodeId));

        await pPage.locator('[role="treeitem"]').first().click();
        await pPage.waitForSelector("#gobp-inspector-tab-proof", { timeout: 5_000 });
        t.eq(
          "backlog-panel",
          `${vp.name}:proof-tab-selected`,
          await pPage.getAttribute("#gobp-inspector-tab-proof", "aria-selected"),
          "true",
        );

        await pPage.click("#gobp-inspector-tab-policy");
        await waitForUiCondition(
          pPage,
          () => document.querySelector("#gobp-inspector-tab-policy")?.getAttribute("aria-selected") === "true",
        );
        t.eq(
          "backlog-panel",
          `${vp.name}:policy-tab-selected`,
          await pPage.getAttribute("#gobp-inspector-tab-policy", "aria-selected"),
          "true",
        );

        await pPage.click("#gobp-inspector-tab-stalls");
        await waitForUiCondition(
          pPage,
          () => document.querySelector("#gobp-inspector-tab-stalls")?.getAttribute("aria-selected") === "true",
        );
        t.eq(
          "backlog-panel",
          `${vp.name}:stalls-tab-selected`,
          await pPage.getAttribute("#gobp-inspector-tab-stalls", "aria-selected"),
          "true",
        );

        // In narrow side-pane layouts (< wide), close the slide-over inspector drawer before clicking main tabs
        const closeBtn = pPage.locator(".gobp-inspector-close");
        if ((await closeBtn.count()) > 0 && (await closeBtn.isVisible())) {
          await closeBtn.click();
          await waitForUiCondition(
            pPage,
            () => !document.querySelector(".gobp-inspector-close"),
          );
        }

        await pPage.click("#gobp-tab-backlog");
        await waitForUiCondition(
          pPage,
          () =>
            document.querySelector("#gobp-tab-backlog")?.getAttribute("aria-selected") === "true" &&
            (document.body.textContent || "").includes("Moore Machine B"),
        );
        t.eq(
          "backlog-panel",
          `${vp.name}:backlog-tab-selected`,
          await pPage.getAttribute("#gobp-tab-backlog", "aria-selected"),
          "true",
        );
        const backlogText = await pPage.textContent("body");
        t.contains("backlog-panel", `${vp.name}:seeded-backlog-visible`, backlogText || "", "Moore Machine B");
        t.contains("backlog-panel", `${vp.name}:seeded-backlog-c4-visible`, backlogText || "", "C4 depth drilldown");
        const agentsCountText = await pPage.textContent("#gobp-tab-orchestrators .gobp-tab-count");
        t.gte("backlog-panel", `${vp.name}:agents-count>=3`, Number(agentsCountText || "0"), 3);
        const backlogCountText = await pPage.textContent("#gobp-tab-backlog .gobp-tab-count");
        t.gte("backlog-panel", `${vp.name}:backlog-count>=2`, Number(backlogCountText || "0"), 2);

        const dims = await pPage.evaluate(() => ({
          sw: document.documentElement.scrollWidth,
          cw: document.documentElement.clientWidth,
          title: document.title,
          brokenImgs: Array.from(document.querySelectorAll("img")).filter((i) => !i.complete || i.naturalWidth === 0).length,
        }));
        t.record("backlog-panel", `${vp.name}:title-nonempty`, Boolean(dims.title && dims.title.length > 0));
        t.eq("backlog-panel", `${vp.name}:zero-broken-images`, dims.brokenImgs, 0);
        t.lte("backlog-panel", `${vp.name}:no-horizontal-overflow`, dims.sw, dims.cw + 2);
        t.eq("backlog-panel", `${vp.name}:zero-external-requests`, pBlockedExternal.length, 0);
        t.eq("backlog-panel", `${vp.name}:zero-console-errors`, pTel.consoleErrors.length, 0);
        t.eq("backlog-panel", `${vp.name}:zero-page-errors`, pTel.pageErrors.length, 0);
      } finally {
        await pCtx.close();
      }
    }
  } finally {
    await browser?.close().catch(() => {});
    await servers.cleanup();
  }

  if (opts.profile === "hollow-shell") {
    const requiredGateCategories = [
      "shell-contract",
      "svg-collisions",
      "hollow-shell",
      "security",
      "embed-matrix",
      "viewport-matrix",
      "backlog-panel",
    ];
    for (const category of requiredGateCategories) {
      const stats = t.categories[category];
      if (!stats || stats.total === 0) {
        t.record("gate-coverage", `${category}:assertions>0`, false);
      }
    }
  }

  const durationMs = Math.round(performance.now() - t0);
  const emptyCategories = Object.entries(t.categories).filter(([, value]) => value.total === 0).map(([key]) => key);
  if (emptyCategories.length > 0) {
    t.record("assertion-floor", "category-nonzero-assertions", false, `Categories with zero assertions: ${emptyCategories.join(", ")}`);
  }
  if (opts.minAssertions > 0 && t.total < opts.minAssertions) {
    t.record("assertion-floor", "min-assertions", false, `Expected at least ${opts.minAssertions} assertions, got ${t.total}`);
  }
  const report = {
    ok: t.failed === 0 && t.total >= opts.minAssertions,
    profile: opts.profile,
    targetRepo: opts.targetRepo,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs,
    runtime: {
      browserExecutable: executablePath,
      playwrightSource,
      platform: process.platform,
    },
    summary: {
      totalAssertions: t.total,
      passed: t.passed,
      failed: t.failed,
      minAssertions: opts.minAssertions,
    },
    categories: t.categories,
    diagnostics,
    failures: t.failures,
  };

  if (opts.report) {
    const outPath = resolve(opts.report);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  console.log(
    `[combinatorial-e2e] profile=${report.profile} assertions=${report.summary.passed}/${report.summary.totalAssertions} failed=${report.summary.failed} durationMs=${durationMs} shell=${report.diagnostics.shellContract?.shellContractStatus} c4Ui=${report.diagnostics.c4UiInteractiveStatus}`,
  );
  if (report.failures.length > 0) {
    for (const f of report.failures.slice(0, 20)) {
      console.error(`  FAIL [${f.category}] ${f.label}: ${f.detail}`);
    }
  }
  process.exit(report.ok ? 0 : 1);
}

run().catch((err) => {
  console.error(`[combinatorial-e2e] FATAL: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exit(2);
});
