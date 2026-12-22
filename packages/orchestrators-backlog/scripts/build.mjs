import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const DIST_DIR = path.join(ROOT, "dist");
const MAX_APP_HTML_BYTES = 1024 * 1024; // 1 MiB (strictly below Antigravity's 10 MiB limit)

fs.mkdirSync(DIST_DIR, { recursive: true });

// 0. Static safety audit on authored plugin source files (src/ and ui/)
function listSourceFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (/\.(?:ts|tsx|js|mjs|css|html)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const sourceAuditChecks = [
  { label: "innerHTML", regex: /\binnerHTML\b/ },
  { label: "outerHTML", regex: /\bouterHTML\b/ },
  { label: "insertAdjacentHTML", regex: /\binsertAdjacentHTML\b/ },
  { label: "document.write", regex: /\bdocument\.write\s*\(/ },
  { label: "eval()", regex: /\beval\s*\(/ },
  { label: "new Function()", regex: /\bnew\s+Function\s*\(/ },
  { label: "EventSource", regex: /\bEventSource\b/ },
  { label: "style closing tag injection", regex: /<\/style/i },
];

const auditDirs = [
  path.join(ROOT, "src"),
  path.join(ROOT, "ui"),
  path.join(ROOT, "opencode"),
  path.join(ROOT, "scripts", "lib"),
];
const auditExtraFiles = [path.join(ROOT, "scripts", "install-opencode.ts")].filter((file) => fs.existsSync(file));
const auditFiles = [...auditDirs.flatMap((dir) => listSourceFiles(dir)), ...auditExtraFiles];

for (const file of auditFiles) {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    // Strip inline /* ... */ block comments and trailing // comments so code AFTER */ is still audited
    const withoutInlineBlocks = rawLine.replace(/\/\*[\s\S]*?\*\//g, "");
    const trimmed = withoutInlineBlocks.trim();
    if (trimmed.length === 0 || trimmed.startsWith("//") || trimmed.startsWith("*")) {
      continue;
    }
    const codePart = withoutInlineBlocks.replace(/(^|\s)\/\/.*$/, "");
    for (const check of sourceAuditChecks) {
      if (check.regex.test(codePart)) {
        if (check.label === "style closing tag injection" && path.basename(file) === "template.html") {
          continue;
        }
        console.error(`Source audit failed in ${path.relative(ROOT, file)}:${i + 1}: detected ${check.label}`);
        process.exit(1);
      }
    }
  }
}

// 1. Build single-file browser UI bundles (no code splitting):
//    - dist/app.html: embedded SEP-1865 MCP App (strict zero-network, used by Antigravity and OpenCode Desktop)
//    - dist/panel.html: standalone browser panel (same UI + same-origin /api/tool bridge to the loopback panel server)
const MAX_PANEL_HTML_BYTES = 1024 * 1024;
const css = fs.readFileSync(path.join(ROOT, "ui", "styles.css"), "utf8").replace(/<\/style/gi, "<\\/style");
const template = fs.readFileSync(path.join(ROOT, "ui", "template.html"), "utf8");

if (!template.includes("/*__INLINE_STYLES__*/") || !template.includes("/*__INLINE_SCRIPT__*/")) {
  console.error("ui/template.html is missing required inline markers");
  process.exit(1);
}

// Prepend Zod v4 jitless preamble so `allowsEval` never invokes `Function("")` under strict CSP `default-src 'none'`.
const zodJitlessPreamble =
  "globalThis.__zod_globalConfig=Object.assign(globalThis.__zod_globalConfig||{},{jitless:!0});";

async function buildHtmlBundle(entryRelativePath, label) {
  const build = await Bun.build({
    entrypoints: [path.join(ROOT, entryRelativePath)],
    target: "browser",
    format: "esm",
    minify: true,
    splitting: false,
    sourcemap: "none",
  });
  if (!build.success) {
    console.error(`${label} build failed:`, build.logs);
    process.exit(1);
  }
  const artifact = build.outputs.find((o) => o.kind === "entry-point") ?? build.outputs[0];
  if (!artifact) {
    console.error(`${label} build produced no output artifact`);
    process.exit(1);
  }
  const jsRaw = await artifact.text();
  const jsSafe = `${zodJitlessPreamble}${jsRaw.replace(/<\/script/gi, "<\\/script")}`;
  const out = template
    .replace("/*__INLINE_STYLES__*/", () => css)
    .replace("/*__INLINE_SCRIPT__*/", () => jsSafe);
  return out;
}

const html = await buildHtmlBundle(path.join("ui", "entry-embedded.ts"), "Embedded UI");
const appHtmlPath = path.join(DIST_DIR, "app.html");
fs.writeFileSync(appHtmlPath, html, "utf8");

const appHtmlBytes = Buffer.byteLength(html, "utf8");
if (appHtmlBytes === 0) {
  console.error("dist/app.html is empty");
  process.exit(1);
}
if (appHtmlBytes >= MAX_APP_HTML_BYTES) {
  console.error(`dist/app.html exceeds 1 MiB budget (${appHtmlBytes} bytes)`);
  process.exit(1);
}

// Verify Zod v4 jitless preamble precedes the bundle script
for (const [label, doc] of [
  ["dist/app.html", html],
]) {
  const preambleIdx = doc.indexOf("globalThis.__zod_globalConfig");
  const firstFuncProbeIdx = doc.indexOf('Function("")');
  if (preambleIdx === -1 || (firstFuncProbeIdx !== -1 && preambleIdx > firstFuncProbeIdx)) {
    console.error(`Offline CSP audit failed for ${label}: Zod v4 jitless preamble must run before allowsEval probe`);
    process.exit(1);
  }
}

// Strict offline & zero-telemetry static audit on dist/app.html (embedded SEP-1865 app: zero network)
const forbiddenChecks = [
  { label: "runtime fetch() call", regex: /\bfetch\s*\(/ },
  { label: "XMLHttpRequest usage", regex: /\bXMLHttpRequest\b/ },
  { label: "WebSocket constructor", regex: /\bnew\s+WebSocket\s*\(/ },
  { label: "EventSource usage", regex: /\bEventSource\b/ },
  { label: "navigator.sendBeacon", regex: /navigator\s*\.\s*sendBeacon/ },
  { label: "external <script src=...>", regex: /<script\b[^>]*\bsrc\s*=/i },
  { label: "external <link href=http...>", regex: /<link\b[^>]*\bhref\s*=\s*["']?https?:/i },
  { label: "nested <iframe>", regex: /<iframe\b/i },
  { label: "telemetry/analytics domain", regex: /\b(?:posthog|sentry\.io|datadoghq|google-analytics|googletagmanager|mixpanel|amplitude|segment\.io)\b/i },
];

for (const check of forbiddenChecks) {
  if (check.regex.test(html)) {
    console.error(`Offline audit failed for dist/app.html: detected ${check.label}`);
    process.exit(1);
  }
}

// Standalone browser panel: same-origin loopback bridge only (no external network/fonts/frames/telemetry).
const panelHtml = await buildHtmlBundle(path.join("ui", "entry-standalone.ts"), "Standalone panel UI");
const panelHtmlPath = path.join(DIST_DIR, "panel.html");
fs.writeFileSync(panelHtmlPath, panelHtml, "utf8");
const panelHtmlBytes = Buffer.byteLength(panelHtml, "utf8");
if (panelHtmlBytes === 0) {
  console.error("dist/panel.html is empty");
  process.exit(1);
}
if (panelHtmlBytes >= MAX_PANEL_HTML_BYTES) {
  console.error(`dist/panel.html exceeds 1 MiB budget (${panelHtmlBytes} bytes)`);
  process.exit(1);
}

const panelPreambleIdx = panelHtml.indexOf("globalThis.__zod_globalConfig");
const panelProbeIdx = panelHtml.indexOf('Function("")');
if (panelPreambleIdx === -1 || (panelProbeIdx !== -1 && panelPreambleIdx > panelProbeIdx)) {
  console.error("Standalone audit failed: Zod v4 jitless preamble must run before allowsEval probe");
  process.exit(1);
}

const panelForbiddenChecks = [
  { label: "absolute fetch() URL", regex: /\bfetch\s*\(\s*["'`]https?:/i },
  { label: "XMLHttpRequest usage", regex: /\bXMLHttpRequest\b/ },
  { label: "WebSocket constructor", regex: /\bnew\s+WebSocket\s*\(/ },
  { label: "EventSource usage", regex: /\bEventSource\b/ },
  { label: "navigator.sendBeacon", regex: /navigator\s*\.\s*sendBeacon/ },
  { label: "external <script src=...>", regex: /<script\b[^>]*\bsrc\s*=/i },
  { label: "external <link href=http...>", regex: /<link\b[^>]*\bhref\s*=\s*["']?https?:/i },
  { label: "nested <iframe>", regex: /<iframe\b/i },
  { label: "telemetry/analytics domain", regex: /\b(?:posthog|sentry\.io|datadoghq|google-analytics|googletagmanager|mixpanel|amplitude|segment\.io)\b/i },
];
for (const check of panelForbiddenChecks) {
  if (check.regex.test(panelHtml)) {
    console.error(`Standalone panel audit failed for dist/panel.html: detected ${check.label}`);
    process.exit(1);
  }
}
if (!panelHtml.includes("/api/tool") || !panelHtml.includes("/api/health")) {
  console.error("Standalone panel audit failed: dist/panel.html does not contain the /api/tool and /api/health bridge markers");
  process.exit(1);
}
if (html.includes("/api/tool")) {
  console.error("Embedded audit failed: dist/app.html must not include the standalone panel bridge");
  process.exit(1);
}

// 2. Build bundled stdio MCP server for Bun runtime (zero runtime node_modules needed)
const serverBuild = await Bun.build({
  entrypoints: [path.join(ROOT, "src", "server.ts")],
  outdir: DIST_DIR,
  naming: "server.mjs",
  target: "bun",
  format: "esm",
  minify: false,
  splitting: false,
  sourcemap: "none",
});

if (!serverBuild.success) {
  console.error("Server build failed:", serverBuild.logs);
  process.exit(1);
}

const serverPath = path.join(DIST_DIR, "server.mjs");
const serverBytes = fs.statSync(serverPath).size;
if (serverBytes === 0) {
  console.error("dist/server.mjs is empty");
  process.exit(1);
}

console.log(
  `Build OK: dist/app.html=${appHtmlBytes} bytes (${(appHtmlBytes / 1024).toFixed(1)} KiB), dist/panel.html=${panelHtmlBytes} bytes (${(panelHtmlBytes / 1024).toFixed(1)} KiB), dist/server.mjs=${serverBytes} bytes (${(serverBytes / 1024).toFixed(1)} KiB)`,
);
