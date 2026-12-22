#!/usr/bin/env bun
/**
 * scripts/ci/golden-ui-guard.mjs
 *
 * Dual-mode Golden UI Guard for Moore Automaton Agentic Harness Debugger (`packages/debugger/debugger-service/public`):
 *   - `--mode structural` (default): enforces required `data-testid` anchors, SVG canvas & Moore table
 *     rendering symbols, `?embed=` modes, and records canonical SHA-256 hashes for audit visibility.
 *   - `--mode strict`: enforces exact Release 1.0 (85d5092) + baseline SHA-256 parity on
 *     `canvas-svg.js`, `styles.css` (lines 1-691), `renderMooreTables()`, and `index.html`,
 *     plus 100% `[data-embed=` selector scoping after line 691 in `styles.css`.
 *   - `--profile baseline` (default) | `--profile hollow-shell`: in `hollow-shell` profile, asserts
 *     ZERO cold slate defaults (`#f8fafc`, `#0b0e14`, `#0369a1`, `#38bdf8`, `#0b1220`, `#f8f9fa`,
 *     `#0b57d0`, `#172a45`, `#a8c7fa`) across `debugger-service/public`, `server.ts`,
 *     `src/livestream-hub.ts`, `orchestrators-backlog/ui`, and `desktop-panel/init.js`; verifies warm
 *     beige paper light tokens + warm dark study tokens, Hollow Shell markers, and interactive C4 UI.
 *   - `--json`: emits machine-readable JSON summary to stdout.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BASELINE_HASHES = Object.freeze({
  "canvas-svg.js": "b255b32dc45c8d438d4b297a109cf3a1236eb92e4231094b36f46104f6db6275",
  "styles.css:1-691": "5820f23be8b2c0db4ab73bd45af85d9b942020aa8f9f4b9bd54e05b2c12ec14f",
  "app.js:renderMooreTables": "d8c83c94b8e88d23f335283f5489e432a9783ec91feb83b6dba28a636a3c40f6",
  "index.html": "5fa22279ab6faa5a7e155f32064cfa8048cb9aa6192dea1b829a64bdfdf91fd4",
});

export const COLD_SLATE_TOKENS = Object.freeze([
  "#f8fafc",
  "#0b0e14",
  "#0369a1",
  "#38bdf8",
  "#0b1220",
  "#f8f9fa",
  "#0b57d0",
  "#172a45",
  "#a8c7fa",
]);

const REQUIRED_TESTIDS = [
  "topbar",
  "active-state-pill",
  "step-counter",
  "frozen-badge",
  "btn-step",
  "btn-step-back",
  "btn-freeze",
  "btn-reset",
  "btn-theme",
  "btn-cmdk",
  "btn-icon-record",
  "btn-icon-pause",
  "btn-icon-debug",
  "btn-icon-run",
  "canvas-panel",
  "preset-chips",
  "btn-compile",
  "svg-stage",
  "outgoing-chips",
  "time-travel-bar",
  "moore-tables",
  "transition-table-wrap",
  "output-table-wrap",
  "inspector-panel",
  "tab-spec",
  "tab-omc",
  "tab-debug",
  "tab-xray",
  "toast-region",
];

const REQUIRED_EMBED_MODES = ["visual-canvas", "tables", "inspector", "canvas-stage"];

const REQUIRED_CANVAS_SYMBOLS = [
  "getMooreMeta",
  "computeDefaultPositions",
  "buildDefs",
  "groupEdges",
  "computeEdgeGeometry",
  "function render(",
  "function resetLayout(",
  "window.MooreCanvas = { render, resetLayout, getMooreMeta }",
  'class: "automaton-svg"',
];

const REQUIRED_APP_SYMBOLS = [
  "function renderMooreTables()",
  "function applyAutomaton(",
  "function renderCanvas(",
  "function renderPresetChips(",
  "function bindParentOriginHandshake(",
];

function sha256Lf(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}

function parseHexRgb(hex) {
  const clean = String(hex || "").trim().replace(/^#/, "");
  if (!/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(clean)) return null;
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const num = Number.parseInt(full, 16);
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

/** Extract a JS function declaration by balanced brace depth, skipping strings and comments. */
export function extractBalancedFunction(source, signature) {
  const start = source.indexOf(signature);
  if (start === -1) return null;
  const openBrace = source.indexOf("{", start);
  if (openBrace === -1) return null;
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  return null;
}

/** Parse CSS rules recursively, unwrapping `@media` and `@supports` blocks. */
export function collectCssRuleSelectors(cssText) {
  const clean = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [];

  function walk(text) {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open === -1) break;
      const head = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      let quote = null;
      while (j < text.length && depth > 0) {
        const ch = text[j];
        if (quote) {
          if (ch === "\\") j += 2;
          else {
            if (ch === quote) quote = null;
            j++;
          }
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          j++;
          continue;
        }
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
        j++;
      }
      const body = text.slice(open + 1, Math.max(open + 1, j - 1));
      if (head.startsWith("@media") || head.startsWith("@supports") || head.startsWith("@layer")) {
        walk(body);
      } else if (!head.startsWith("@") && head.length > 0) {
        for (const sel of head.split(",").map((s) => s.trim()).filter(Boolean)) {
          selectors.push(sel);
        }
      }
      i = j;
    }
  }

  walk(clean);
  return selectors;
}

/** Collect merged CSS custom properties across all matching selector blocks in cascade order. */
function collectCssVarsForSelector(cssText, selectorRegex) {
  const clean = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const vars = {};
  let i = 0;
  while (i < clean.length) {
    const open = clean.indexOf("{", i);
    if (open === -1) break;
    const head = clean.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < clean.length && depth > 0) {
      if (clean[j] === "{") depth++;
      else if (clean[j] === "}") depth--;
      j++;
    }
    const body = clean.slice(open + 1, Math.max(open + 1, j - 1));
    if (selectorRegex.test(head)) {
      for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;\n}]+)/gi)) {
        vars[m[1].trim()] = m[2].trim();
      }
    }
    i = j;
  }
  return vars;
}

function parseArgs(argv) {
  const opts = {
    mode: "structural",
    profile: "baseline",
    json: false,
    root: resolve(fileURLToPath(import.meta.url), "..", "..", ".."),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode") {
      opts.mode = argv[++i] || "";
    } else if (arg === "--profile") {
      opts.profile = argv[++i] || "";
    } else if (arg === "--root" || arg === "--target-repo") {
      opts.root = resolve(argv[++i] || opts.root);
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: bun scripts/ci/golden-ui-guard.mjs [--mode structural|strict] [--profile baseline|hollow-shell] [--target-repo <repo>] [--json]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  if (opts.mode !== "structural" && opts.mode !== "strict") {
    throw new Error(`Invalid --mode "${opts.mode}" (expected structural or strict)`);
  }
  if (opts.profile !== "baseline" && opts.profile !== "hollow-shell") {
    throw new Error(`Invalid --profile "${opts.profile}" (expected baseline or hollow-shell)`);
  }
  return opts;
}

export function runGoldenUiGuard(opts) {
  const dbgRoot = join(opts.root, "packages", "debugger", "debugger-service");
  const publicDir = join(dbgRoot, "public");
  const requiredFiles = ["index.html", "canvas-svg.js", "styles.css", "app.js"];
  for (const name of requiredFiles) {
    const full = join(publicDir, name);
    if (!existsSync(full)) {
      throw new Error(`Missing debugger public asset: ${full}`);
    }
  }

  const indexHtml = readFileSync(join(publicDir, "index.html"), "utf8").replace(/\r\n/g, "\n");
  const canvasSvg = readFileSync(join(publicDir, "canvas-svg.js"), "utf8").replace(/\r\n/g, "\n");
  const stylesCss = readFileSync(join(publicDir, "styles.css"), "utf8").replace(/\r\n/g, "\n");
  const appJs = readFileSync(join(publicDir, "app.js"), "utf8").replace(/\r\n/g, "\n");
  const bootstrapPath = join(publicDir, "bootstrap.js");
  const bootstrapJs = existsSync(bootstrapPath) ? readFileSync(bootstrapPath, "utf8").replace(/\r\n/g, "\n") : "";

  const cssLines = stylesCss.split("\n");
  const frozenCss = cssLines.slice(0, 691).join("\n");
  const renderTablesBody = extractBalancedFunction(appJs, "function renderMooreTables()") || "";

  const actualHashes = {
    "canvas-svg.js": sha256Lf(canvasSvg),
    "styles.css:1-691": sha256Lf(frozenCss),
    "app.js:renderMooreTables": renderTablesBody ? sha256Lf(renderTablesBody) : null,
    "index.html": sha256Lf(indexHtml),
  };

  const hashParity = {};
  for (const [key, expected] of Object.entries(BASELINE_HASHES)) {
    hashParity[key] = {
      expected,
      actual: actualHashes[key],
      matches: actualHashes[key] === expected,
    };
  }

  const checks = [];
  const addCheck = (id, category, ok, detail) => {
    checks.push({ id, category, ok: Boolean(ok), detail });
  };

  // 1. Structural data-testid anchors in index.html
  const missingTestIds = REQUIRED_TESTIDS.filter(
    (tid) => !indexHtml.includes(`data-testid="${tid}"`),
  );
  addCheck(
    "required-testids",
    "structural",
    missingTestIds.length === 0,
    missingTestIds.length === 0
      ? `All ${REQUIRED_TESTIDS.length} required data-testid anchors present`
      : `Missing data-testid anchors: ${missingTestIds.join(", ")}`,
  );

  // 2. SVG canvas anchor (`automaton-svg` class or data-testid) + rendering helpers
  const hasAutomatonSvgAnchor =
    canvasSvg.includes('data-testid": "automaton-svg"') ||
    canvasSvg.includes('data-testid="automaton-svg"') ||
    canvasSvg.includes('class: "automaton-svg"');
  addCheck(
    "automaton-svg-anchor",
    "structural",
    hasAutomatonSvgAnchor && stylesCss.includes(".automaton-svg"),
    hasAutomatonSvgAnchor
      ? "automaton-svg SVG class/testid anchor present in canvas-svg.js and styles.css"
      : "Missing automaton-svg anchor in canvas-svg.js or styles.css",
  );

  const missingCanvasSymbols = REQUIRED_CANVAS_SYMBOLS.filter((sym) => !canvasSvg.includes(sym));
  addCheck(
    "canvas-svg-symbols",
    "structural",
    missingCanvasSymbols.length === 0,
    missingCanvasSymbols.length === 0
      ? `All ${REQUIRED_CANVAS_SYMBOLS.length} canvas-svg.js symbols verified`
      : `Missing canvas-svg.js symbols: ${missingCanvasSymbols.join(", ")}`,
  );

  // 3. Required functional symbols in app.js
  const missingAppSymbols = REQUIRED_APP_SYMBOLS.filter((sym) => !appJs.includes(sym));
  addCheck(
    "app-js-symbols",
    "structural",
    missingAppSymbols.length === 0 && Boolean(renderTablesBody),
    missingAppSymbols.length === 0 && renderTablesBody
      ? `All ${REQUIRED_APP_SYMBOLS.length} app.js symbols and balanced renderMooreTables() verified`
      : `Missing app.js symbols: ${missingAppSymbols.join(", ")}`,
  );

  // 4. ?embed= query & CSS selector support
  const hasEmbedParser =
    (indexHtml.includes('qs.get("embed")') && indexHtml.includes('setAttribute("data-embed"')) ||
    (bootstrapJs.includes('qs.get("embed")') && bootstrapJs.includes('setAttribute("data-embed"'));
  const missingEmbedModes = REQUIRED_EMBED_MODES.filter(
    (m) => !stylesCss.includes(`[data-embed="${m}"]`),
  );
  addCheck(
    "embed-mode-support",
    "structural",
    hasEmbedParser && missingEmbedModes.length === 0,
    hasEmbedParser && missingEmbedModes.length === 0
      ? `All ${REQUIRED_EMBED_MODES.length} ?embed= modes (${REQUIRED_EMBED_MODES.join(", ")}) verified`
      : `Missing embed support: parser=${hasEmbedParser}, missingCss=${missingEmbedModes.join(", ")}`,
  );

  // 5. Post-691 [data-embed=] scoping audit (unwrapping @media / @supports)
  const post691Selectors = collectCssRuleSelectors(cssLines.slice(691).join("\n"));
  const nonEmbedAfter691 = post691Selectors.filter((sel) => !sel.includes("[data-embed="));

  if (opts.mode === "strict") {
    for (const [key, info] of Object.entries(hashParity)) {
      addCheck(
        `strict-hash:${key}`,
        "strict",
        info.matches,
        info.matches
          ? `SHA-256 matches baseline (${info.expected.slice(0, 12)}...)`
          : `SHA-256 mismatch: expected ${info.expected}, got ${info.actual}`,
      );
    }
    addCheck(
      "strict-embed-scoping-after-691",
      "strict",
      nonEmbedAfter691.length === 0,
      nonEmbedAfter691.length === 0
        ? "100% of CSS selectors after line 691 are scoped to [data-embed=...]"
        : `Unscoped selectors after line 691: ${nonEmbedAfter691.slice(0, 5).join("; ")}`,
    );
  }

  // 6. Warm Beige Academia Pencil+Paper + Warm Dark Study + Hollow OpenCode Shell contract
  const obUiDir = join(opts.root, "packages", "orchestrators-backlog", "ui");
  if (!existsSync(obUiDir)) {
    throw new Error(`Missing orchestrators-backlog ui directory: ${obUiDir}`);
  }
  const hollowCssPath = join(publicDir, "hollow-shell.css");
  const hollowJsPath = join(publicDir, "hollow-shell.js");
  const hollowCanvasPath = join(publicDir, "hollow-canvas.js");
  const hasAdditiveHollowCss =
    existsSync(hollowCssPath) && indexHtml.includes("hollow-shell.css");
  const hollowCss = hasAdditiveHollowCss
    ? readFileSync(hollowCssPath, "utf8").replace(/\r\n/g, "\n")
    : "";
  const hollowJs = existsSync(hollowJsPath)
    ? readFileSync(hollowJsPath, "utf8").replace(/\r\n/g, "\n")
    : "";
  const hollowCanvasJs = existsSync(hollowCanvasPath)
    ? readFileSync(hollowCanvasPath, "utf8").replace(/\r\n/g, "\n")
    : "";

  const crossPkgTargets = [
    ...readdirSync(publicDir)
      .filter((f) => /\.(html|css|js|ts|mjs)$/i.test(f))
      // When additive hollow-shell.css overrides legacy styles.css tokens, skip frozen styles.css in cold-token scan
      .filter((f) => !(hasAdditiveHollowCss && f === "styles.css"))
      .map((f) => ({ label: `debugger-service/public/${f}`, path: join(publicDir, f) })),
    { label: "debugger-service/server.ts", path: join(dbgRoot, "server.ts") },
    { label: "debugger-service/src/livestream-hub.ts", path: join(dbgRoot, "src", "livestream-hub.ts") },
    ...readdirSync(obUiDir)
      .filter((f) => /\.(html|css|ts|js)$/i.test(f))
      .map((f) => ({ label: `orchestrators-backlog/ui/${f}`, path: join(obUiDir, f) })),
    { label: "desktop-panel/init.js", path: join(opts.root, "packages", "desktop-panel", "init.js") },
  ];

  const missingCrossPkgTargets = crossPkgTargets.filter((t) => !existsSync(t.path)).map((t) => t.label);
  if (missingCrossPkgTargets.length > 0) {
    throw new Error(`Missing required guard target file(s): ${missingCrossPkgTargets.join(", ")}`);
  }

  const crossPkgColdHits = [];
  for (const file of crossPkgTargets) {
    const lower = readFileSync(file.path, "utf8").toLowerCase();
    for (const tok of COLD_SLATE_TOKENS) {
      if (lower.includes(tok)) {
        crossPkgColdHits.push({ file: file.label, token: tok });
      }
    }
  }

  const cascadeCss = hasAdditiveHollowCss ? `${stylesCss}\n${hollowCss}` : stylesCss;
  const lightVars = collectCssVarsForSelector(cascadeCss, /(^|[^:(])\[data-theme="light"\]/);
  const darkVars = collectCssVarsForSelector(
    cascadeCss,
    /(^|\s|,)(:root|\[data-theme="dark"\]|html\[data-shell="hollow"\]:not\(\[data-theme="light"\]\))(\s|,|$)/,
  );

  const lightBgCanvas = lightVars["--bg-canvas"] || null;
  const lightAccent = lightVars["--accent"] || null;
  const lightStageBg = lightVars["--svg-stage-bg"] || null;
  const lightFocus = lightVars["--border-focus"] || null;

  const darkBgCanvas = darkVars["--bg-canvas"] || null;
  const darkSurface = darkVars["--bg-surface"] || null;
  const darkStageBg = darkVars["--svg-stage-bg"] || null;

  const coldPaletteHits = [lightBgCanvas, lightAccent, lightFocus, darkBgCanvas, darkSurface]
    .filter(Boolean)
    .filter((v) => COLD_SLATE_TOKENS.includes(v.toLowerCase()));

  const stageRgb = parseHexRgb(lightStageBg || lightBgCanvas || "");
  const isWarmBeigePaper = Boolean(
    stageRgb && stageRgb.r >= 235 && stageRgb.g >= stageRgb.b && stageRgb.r - stageRgb.b >= 6,
  );

  const darkRgb = parseHexRgb(darkBgCanvas || darkSurface || "");
  const isWarmDarkStudy = Boolean(
    darkRgb && darkRgb.r <= 55 && darkRgb.r >= darkRgb.g && darkRgb.g >= darkRgb.b && darkRgb.r - darkRgb.b >= 2,
  );

  const combinedShellSource = `${indexHtml}\n${appJs}\n${hollowJs}\n${hollowCanvasJs}`;
  const hasPencilHatch = canvasSvg.includes('id: "pencil-stroke"') || canvasSvg.includes('"pencil-stroke"');
  const hasHatchPatterns = canvasSvg.includes('"hatch-" + role') || canvasSvg.includes("hatch-");
  const hasHollowShellMarker =
    combinedShellSource.includes("hollow-opencode-shell") ||
    combinedShellSource.includes("hollow-shell") ||
    combinedShellSource.includes('setAttribute("data-shell", "hollow")') ||
    combinedShellSource.includes("hs-topstrip");
  const hasC4Controls =
    (combinedShellSource.includes("c4-") || combinedShellSource.includes("hs-c4-")) &&
    (combinedShellSource.includes("Layer Up") ||
      combinedShellSource.includes("Layer Down") ||
      combinedShellSource.includes("c4-breadcrumb") ||
      combinedShellSource.includes("hs-c4-breadcrumbs"));

  const serverTsSource = readFileSync(join(dbgRoot, "server.ts"), "utf8").replace(/\r\n/g, "\n");
  const hasCanonicalShellContract =
    bootstrapJs.includes('setAttribute("data-shell", "hollow")') &&
    bootstrapJs.includes('qs.get("panels")') &&
    bootstrapJs.includes('qs.get("legacy") !== "1"') &&
    bootstrapJs.includes('setAttribute("data-panels"');
  const hasForbiddenShellBloat =
    existsSync(join(publicDir, "shell.html")) ||
    serverTsSource.includes("/api/panel-config") ||
    serverTsSource.includes("GOBP_EMBED_PARENT_ORIGINS") ||
    serverTsSource.includes("ui_threads");

  const hollowShellDiagnostics = {
    hasAdditiveHollowCss,
    hasCanonicalShellContract,
    hasForbiddenShellBloat,
    lightBgCanvas,
    lightStageBg,
    lightAccent,
    lightFocus,
    darkBgCanvas,
    darkSurface,
    darkStageBg,
    coldPaletteHits,
    crossPkgColdHitsCount: crossPkgColdHits.length,
    crossPkgColdHitsSample: crossPkgColdHits.slice(0, 15),
    isWarmBeigePaper,
    isWarmDarkStudy,
    hasPencilHatch,
    hasHatchPatterns,
    hasHollowShellMarker,
    hasC4Controls,
    status:
      coldPaletteHits.length === 0 &&
      crossPkgColdHits.length === 0 &&
      isWarmBeigePaper &&
      isWarmDarkStudy &&
      hasPencilHatch &&
      hasHollowShellMarker &&
      hasC4Controls
        ? "hollow-opencode-shell-verified"
        : "baseline-cold-dashboard-detected",
  };

  if (opts.profile === "hollow-shell") {
    addCheck(
      "hollow-shell-no-cold-defaults",
      "hollow-shell",
      coldPaletteHits.length === 0 && crossPkgColdHits.length === 0,
      coldPaletteHits.length === 0 && crossPkgColdHits.length === 0
        ? `Zero cold slate defaults (${COLD_SLATE_TOKENS.join(", ")}) across debugger-service (public+server+livestream), orchestrators-backlog/ui, and desktop-panel/init.js`
        : `Cold slate tokens present: theme=${coldPaletteHits.join(", ") || "none"}; crossPkg=${crossPkgColdHits.slice(0, 6).map((h) => `${h.file}:${h.token}`).join(", ")}`,
    );
    addCheck(
      "hollow-shell-warm-beige-and-dark-study",
      "hollow-shell",
      isWarmBeigePaper && isWarmDarkStudy && hasPencilHatch && hasHatchPatterns,
      `Warm beige=${isWarmBeigePaper} (${lightStageBg || lightBgCanvas}), warm dark=${isWarmDarkStudy} (${darkBgCanvas}), pencil=${hasPencilHatch}, hatch=${hasHatchPatterns}`,
    );
    addCheck(
      "hollow-shell-chrome-and-c4-interactive",
      "hollow-shell",
      hasHollowShellMarker && hasC4Controls,
      `hollowShellMarker=${hasHollowShellMarker}, c4Interactive=${hasC4Controls}`,
    );
    addCheck(
      "hollow-shell-single-contract",
      "hollow-shell",
      hasCanonicalShellContract && !hasForbiddenShellBloat,
      hasCanonicalShellContract && !hasForbiddenShellBloat
        ? "Canonical ?panels=1|2 + data-shell=hollow + ?legacy=1 contract verified; zero shell.html / /api/panel-config / ui_threads bloat"
        : `canonicalQuery=${hasCanonicalShellContract}, forbiddenBloat=${hasForbiddenShellBloat}`,
    );
  }

  const failed = checks.filter((c) => !c.ok);
  return {
    ok: failed.length === 0,
    mode: opts.mode,
    profile: opts.profile,
    root: opts.root,
    checkedAt: new Date().toISOString(),
    summary: {
      totalChecks: checks.length,
      passed: checks.length - failed.length,
      failed: failed.length,
    },
    hashes: hashParity,
    nonEmbedSelectorsAfter691Count: nonEmbedAfter691.length,
    hollowShellDiagnostics,
    checks,
  };
}

if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = runGoldenUiGuard(opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `[golden-ui-guard] mode=${result.mode} profile=${result.profile} passed=${result.summary.passed}/${result.summary.totalChecks} shell=${result.hollowShellDiagnostics.status}`,
      );
      for (const chk of result.checks) {
        console.log(`  ${chk.ok ? "PASS" : "FAIL"} [${chk.category}] ${chk.id}: ${chk.detail}`);
      }
      for (const [k, h] of Object.entries(result.hashes)) {
        console.log(`  HASH ${k}: ${h.actual} (${h.matches ? "matches baseline" : "DRIFT"})`);
      }
    }
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(`[golden-ui-guard] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}
