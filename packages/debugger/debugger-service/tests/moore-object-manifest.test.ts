import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildMooreObjectManifest } from "../src/moore-object-manifest.ts";
import {
  ifNoneMatchMatches,
  isLocalLoopbackOrigin,
  normalizeLocalLoopbackOrigin,
} from "../src/automaton-routes.ts";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const DEBUGGER_ROOT = resolve(import.meta.dir, "..");
const WORKSPACE_ROOT = resolve(DEBUGGER_ROOT, "..");
const PUBLIC_DIR = join(DEBUGGER_ROOT, "public");
const SRC_DIR = join(DEBUGGER_ROOT, "src");

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const num = Number.parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7126 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractSymmetricVerbs(reverseDriverSource: string): Set<string> {
  const block = reverseDriverSource.match(/export type SymmetricVerb\s*=([\s\S]*?);/)?.[1] ?? "";
  const verbs = new Set<string>();
  const rx = /"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(block)) !== null) {
    verbs.add(m[1]);
  }
  return verbs;
}

describe("Moore Automaton Composite Object Manifest & UI-Epoch 1 canvas-stage", () => {
  let running: RunningDebuggerServer;
  let tempDir: string;

  beforeAll(() => {
    tempDir = join(tmpdir(), `moore-manifest-test-${Date.now().toString(36)}`);
    mkdirSync(tempDir, { recursive: true });
    running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: WORKSPACE_ROOT,
      dbPath: join(tempDir, "manifest-test.sqlite"),
    });
  });

  afterAll(() => {
    running.stop();
    if (existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("declares strict Repo #4 ownership, schemaVersion 1.1.0, canvasStageEmbedPath, 7 sub-objects, and 4 typed Ring-1 companions", () => {
    const manifest = buildMooreObjectManifest("http://127.0.0.1:4129");
    expect(manifest.ok).toBe(true);
    expect(manifest.schemaVersion).toBe("1.1.0");
    expect(manifest.objectId).toBe("moore-automaton");
    expect(manifest.ownerRepo).toBe("Agentic-Resources/moore-automata");
    expect(manifest.strictRepoOwnershipOnly).toBe(true);
    expect(manifest.primarySubObjectId).toBe("moore.visual-canvas");
    expect(manifest.canvasStageEmbedPath).toBe("/?embed=canvas-stage");
    expect(manifest.subObjects.length).toBe(7);

    const primary = manifest.subObjects.find((s) => s.id === "moore.visual-canvas");
    expect(primary).toBeDefined();
    expect(primary!.role).toBe("primary");
    expect(primary!.proximityRing).toBe(0);
    expect(primary!.migrationStatus).toBe("active");
    expect(primary!.embedPath).toBe("/?embed=visual-canvas");
    expect(primary!.coupledFeatures.length).toBe(3);

    for (const sub of manifest.subObjects) {
      expect(sub.ownerObject).toBe("moore-automaton");
      expect(sub.ownerRepo).toBe("Agentic-Resources/moore-automata");
      expect(sub.resizable).toBe(true);
      expect([0, 1, 2, 3]).toContain(sub.proximityRing);
    }

    // Verify every reverseVerbs entry is a real SymmetricVerb defined in reverse-driver.ts
    const reverseDriverSrc = readFileSync(join(SRC_DIR, "reverse-driver.ts"), "utf8");
    const validVerbs = extractSymmetricVerbs(reverseDriverSrc);
    expect(validVerbs.size).toBeGreaterThan(20);

    expect(manifest.ring1Companions.length).toBe(4);
    expect(manifest.ring1Companions.map((c) => c.id)).toEqual([
      "moore.header-bar",
      "moore.preset-strip",
      "moore.nl-editor",
      "moore.stepper-bar",
    ]);
    expect(manifest.ring1Companions.map((c) => c.clipRef)).toEqual([
      "Clip 5",
      "Clip 4",
      "Clip 3",
      "Clip 1",
    ]);

    for (const companion of manifest.ring1Companions) {
      expect(companion.ownerObject).toBe("moore-automaton");
      expect(companion.ownerRepo).toBe("Agentic-Resources/moore-automata");
      expect(companion.proximityRing).toBe(1);
      expect(companion.allowCrossServiceCodeImports).toBe(false);
      expect(companion.postMessageEvent).toBe("omf:moore:state");
      expect(companion.reverseVerbs.length).toBeGreaterThanOrEqual(2);
      expect(companion.readEndpoint.startsWith("/api/")).toBe(true);
      for (const verb of companion.reverseVerbs) {
        expect(validVerbs.has(verb)).toBe(true);
      }
    }

    const stepperBar = manifest.ring1Companions.find((c) => c.id === "moore.stepper-bar")!;
    expect(stepperBar.reverseVerbs).toContain("freeze");
    expect(stepperBar.reverseVerbs).toContain("resume");
  });

  test("styles.css defines additive [data-embed=\"canvas-stage\"] layout, modal/toast scroll guards, and WCAG 2.2 AA contrast", () => {
    const css = readFileSync(join(PUBLIC_DIR, "styles.css"), "utf8");

    expect(css).toContain('html[data-embed="canvas-stage"]');
    expect(css).toContain('[data-embed="canvas-stage"] .topbar');
    expect(css).toContain('[data-embed="canvas-stage"] .nl-author-bar');
    expect(css).toContain('[data-embed="canvas-stage"] .stepper-dock');
    expect(css).toContain('[data-embed="canvas-stage"] .moore-tables-grid');
    expect(css).toContain('[data-embed="canvas-stage"] #inspector-panel');
    expect(css).toContain('[data-embed="canvas-stage"] #cmdk-dialog');
    expect(css).toContain('[data-embed="canvas-stage"] .workbench');
    expect(css).toContain("align-items: stretch;");
    expect(css).toContain('[data-embed="canvas-stage"] #canvas-panel');
    expect(css).toContain("border: 0;");
    expect(css).toContain('[data-embed="canvas-stage"] #svg-stage');
    expect(css).toContain('[data-embed="canvas-stage"] .modal-dialog');
    expect(css).toContain("max-height: calc(100vh - 24px);");
    expect(css).toContain('[data-embed="canvas-stage"] .toast-region');
    expect(css).toContain("max-height: calc(100vh - 32px);");

    // Backwards-compatible legacy embeds remain intact + narrow right-rail horizontal table scroll
    expect(css).toContain('[data-embed="visual-canvas"]');
    expect(css).toContain('[data-embed="tables"]');
    expect(css).toContain('[data-embed="tables"] .data-table');
    expect(css).toContain('[data-embed="tables"] .moore-table');
    expect(css).toContain("table-layout: auto;");
    expect(css).toContain("width: max-content;");
    expect(css).toContain('[data-embed="inspector"]');

    // Golden Light Paper V1 WCAG 2.2 AA contrast refinements (Light theme) + dark hint bump
    expect(css).toContain("#0369a1");
    expect(css).toContain("#e0f2fe");
    expect(css).toContain("#0284c7");
    expect(css).toContain("#166534");
    expect(css).toContain("#dcfce7");
    expect(css).toContain("#15803d");
    expect(css).toContain("#b6c4d8");

    expect(contrastRatio("#0369a1", "#e0f2fe")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#166534", "#dcfce7")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#15803d", "#dcfce7")).toBeGreaterThanOrEqual(4.0);
    expect(contrastRatio("#b6c4d8", "#151c2b")).toBeGreaterThanOrEqual(4.5);
  });

  test("Layer-2 Mechanical Sacred Golden UI Freeze guard: Release 1.0 (85d5092) SHA-256 parity and 100% [data-embed=] scoping after line 691", () => {
    const svgLf = readFileSync(join(PUBLIC_DIR, "canvas-svg.js"), "utf8").replace(/\r\n/g, "\n");
    const cssLf = readFileSync(join(PUBLIC_DIR, "styles.css"), "utf8").replace(/\r\n/g, "\n");
    const appLf = readFileSync(join(PUBLIC_DIR, "app.js"), "utf8").replace(/\r\n/g, "\n");

    // 1. canvas-svg.js byte-identical to Release 1.0 (85d5092)
    expect(sha256(svgLf)).toBe("b255b32dc45c8d438d4b297a109cf3a1236eb92e4231094b36f46104f6db6275");

    // 2. styles.css lines 1-691 byte-identical to Release 1.0 (85d5092)
    const cssLines = cssLf.split("\n");
    const frozenCss = cssLines.slice(0, 691).join("\n");
    expect(sha256(frozenCss)).toBe("5820f23be8b2c0db4ab73bd45af85d9b942020aa8f9f4b9bd54e05b2c12ec14f");

    // 3. Every non-comment CSS rule selector after line 691 MUST carry [data-embed=...] scope (0% standalone drift)
    const appendedCss = cssLines
      .slice(691)
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleHeads = Array.from(appendedCss.matchAll(/([^{}@]+)\{/g))
      .map((m) => m[1].trim())
      .filter(Boolean);
    expect(ruleHeads.length).toBeGreaterThan(10);
    for (const head of ruleHeads) {
      const selectors = head
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const sel of selectors) {
        expect(sel).toContain("[data-embed=");
      }
    }

    // 4. renderMooreTables() in app.js byte-identical to Release 1.0 (85d5092)
    const fnMatch = appLf.match(/function renderMooreTables\(\) \{[\s\S]*?\n  \}/);
    expect(fnMatch).not.toBeNull();
    expect(sha256(fnMatch![0])).toBe("d8c83c94b8e88d23f335283f5489e432a9783ec91feb83b6dba28a636a3c40f6");
  });

  test("app.js & automaton-routes implement strict loopback origin validation ([::1] + port bounds), omf:moore:ready, origin propagation, and embed boundary guards", () => {
    // Executable loopback origin canonicalization & validation tests
    expect(normalizeLocalLoopbackOrigin("http://127.0.0.1:4132")).toBe("http://127.0.0.1:4132");
    expect(normalizeLocalLoopbackOrigin("HTTP://LOCALHOST:4132")).toBe("http://localhost:4132");
    expect(normalizeLocalLoopbackOrigin("http://localhost:80")).toBe("http://localhost");
    expect(normalizeLocalLoopbackOrigin("https://127.0.0.1:443")).toBe("https://127.0.0.1");
    expect(normalizeLocalLoopbackOrigin("http://[::1]:4132")).toBe("http://[::1]:4132");
    expect(normalizeLocalLoopbackOrigin("http://[::1]:80")).toBe("http://[::1]");
    expect(normalizeLocalLoopbackOrigin("https://localhost:65535")).toBe("https://localhost:65535");
    // Strict RFC 6454 rejections: trailing slash, whitespace, leading-zero port, credentials, extra path/query/hash
    expect(normalizeLocalLoopbackOrigin("http://127.0.0.1:4132/")).toBeNull();
    expect(normalizeLocalLoopbackOrigin("http://localhost/")).toBeNull();
    expect(normalizeLocalLoopbackOrigin(" http://127.0.0.1:4132 ")).toBeNull();
    expect(normalizeLocalLoopbackOrigin("http://127.0.0.1:04132")).toBeNull();
    expect(normalizeLocalLoopbackOrigin("http://127.0.0.1:0")).toBeNull();
    expect(normalizeLocalLoopbackOrigin("http://127.0.0.1:99999")).toBeNull();
    expect(normalizeLocalLoopbackOrigin("http://127.0.0.1:4132/extra")).toBeNull();
    expect(normalizeLocalLoopbackOrigin("http://127.0.0.1:4132/?q=1")).toBeNull();
    expect(normalizeLocalLoopbackOrigin("http://127.0.0.1:4132/#hash")).toBeNull();
    expect(normalizeLocalLoopbackOrigin("https://evil.example:4132")).toBeNull();
    expect(normalizeLocalLoopbackOrigin("http://user:pass@127.0.0.1:4132")).toBeNull();

    expect(isLocalLoopbackOrigin("http://127.0.0.1:4132")).toBe(true);
    expect(isLocalLoopbackOrigin("http://localhost:4132")).toBe(true);
    expect(isLocalLoopbackOrigin("http://[::1]:4132")).toBe(true);
    expect(isLocalLoopbackOrigin("http://127.0.0.1:4132/")).toBe(false);
    expect(isLocalLoopbackOrigin("http://127.0.0.1:04132")).toBe(false);

    // RFC 9110 §8.8.3 case-sensitive weak ETag comparison, strict etagc char class, & quote-aware comma splitting
    expect(ifNoneMatchMatches('"abc123"', '"abc123"')).toBe(true);
    expect(ifNoneMatchMatches('W/"abc123"', '"abc123"')).toBe(true);
    expect(ifNoneMatchMatches('"other", W/"abc123"', '"abc123"')).toBe(true);
    expect(ifNoneMatchMatches('"a,b", W/"c,d"', '"c,d"')).toBe(true);
    expect(ifNoneMatchMatches("*", '"abc123"')).toBe(true);
    expect(ifNoneMatchMatches('w/"abc123"', '"abc123"')).toBe(false);
    expect(ifNoneMatchMatches("abc123", '"abc123"')).toBe(false);
    expect(ifNoneMatchMatches("W/abc123", '"abc123"')).toBe(false);
    expect(ifNoneMatchMatches('"has space"', '"has space"')).toBe(false);
    expect(ifNoneMatchMatches('"bad\r\ntag"', '"bad\r\ntag"')).toBe(false);

    const appJs = readFileSync(join(PUBLIC_DIR, "app.js"), "utf8").replace(/\r\n/g, "\n");
    expect(appJs).toContain("function normalizeLoopbackOrigin(raw)");
    expect(appJs).toContain("function isLoopbackOrigin(raw)");
    expect(appJs).toContain("function resolveLoopbackParentOrigin()");
    expect(appJs).toContain("function bindParentOriginHandshake()");
    expect(appJs).toContain("function emitParentStateSync(aut, originOverride)");
    expect(appJs).toContain("verifiedParentOrigin");
    expect(appJs).toContain("ancestorOrigins");
    expect(appJs).toContain('get("parentOrigin")');
    expect(appJs).toContain("return normalizeLoopbackOrigin(qp);");
    expect(appJs).toContain("if (parsed.username || parsed.password) return null;");
    expect(appJs).toContain('if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;');
    expect(appJs).toContain("document.referrer");
    expect(appJs).toContain("`http://${host}:4132`");
    expect(appJs).toContain('"http://[::1]:4132"');
    expect(appJs).toContain('"omf:moore:hello"');
    expect(appJs).toContain('"omf:moore:sync-request"');
    expect(appJs).toContain('"omf:moore:request-sync"');
    expect(appJs).toContain('"omf:theme"');
    expect(appJs).toContain('type: "omf:moore:ready"');
    expect(appJs).toContain('type: "omf:moore:state"');
    expect(appJs).toContain("origin: emittedOrigin");
    expect(appJs).toContain('if (emittedOrigin !== "ui") {\n      state.lastOrigin = "ui";\n    }');
    // Handshake preserves pending SSE state.lastOrigin while still emitting "ui" on passive reply
    const handshakeBlock = appJs.slice(
      appJs.indexOf("function bindParentOriginHandshake()"),
      appJs.indexOf("function applyAutomaton("),
    );
    expect(handshakeBlock).toContain('emitParentStateSync(state.automaton, "ui");');
    expect(handshakeBlock).not.toContain('state.lastOrigin = "ui";');
    expect(appJs).toContain("function sanitizeOriginTag(raw, fallback)");
    expect(appJs).toContain("function cleanupReverseSync()");
    expect(appJs).toContain('window.addEventListener("pagehide", cleanupReverseSync)');
    expect(appJs).toContain('window.addEventListener("pageshow", (ev) => {');
    expect(appJs).toContain("if (ev && ev.persisted && !sseConn)");
    const stateSyncBlock = appJs.slice(
      appJs.indexOf('es.addEventListener("state-sync"'),
      appJs.indexOf('es.addEventListener("ui-command"'),
    );
    const staleGuardIdx = stateSyncBlock.indexOf("if (payload.causalCutSeq < (state.lastCausalCutSeq ?? 0)) return;");
    const originAssignIdx = stateSyncBlock.indexOf("state.lastOrigin = origin;");
    expect(staleGuardIdx).toBeGreaterThan(-1);
    expect(originAssignIdx).toBeGreaterThan(staleGuardIdx);
    expect(appJs).toContain('const origin = sanitizeOriginTag(payload.origin, "cli");');
    expect(appJs).toContain("state.lastOrigin = origin;");
    expect(appJs).toContain("function applyAutomaton(aut, frames, causalCutSeq)");
    expect(appJs).toContain("if (causalCutSeq < (state.lastCausalCutSeq ?? 0)) return;");
    expect(appJs).toContain("data.causalCutSeq");
    expect(appJs).toContain('!Array.isArray(data) && typeof data.causalCutSeq !== "number"');
    expect(appJs).toContain('rawSeq !== null && rawSeq.trim() !== ""');
    expect(appJs).toContain("Number.isFinite(hdrSeq) && hdrSeq >= 0");
    expect(appJs).toContain('Object.prototype.hasOwnProperty.call(payload, "type")');
    expect(appJs).toContain('typeof payload.type !== "string"');
    expect(appJs).toContain("!PARENT_SYNC_TRIGGERS.has(payload.type)");
    expect(appJs).toContain("if (isCanvasStage) return;");
    expect(appJs).toContain('e.key.toLowerCase() === "t" && !isCanvasStage');
    expect(appJs).toContain('e.key === "/" && !isCanvasStage');
    expect(appJs).toContain('verb === "ui.cmdk.open" && document.documentElement.dataset.embed !== "canvas-stage"');
    // SSE watermark isolation & post-restart reconnect reset
    expect(appJs).toContain("let sseDisconnected = false;");
    expect(appJs).toContain("es.onerror = () => {");
    expect(appJs).toContain("if (sseDisconnected) {");
    expect(appJs).toContain("state.lastCausalCutSeq = 0;");
    expect(appJs).toContain("payload.causalCutSeq >= 0");
    const uiCmdBlock = appJs.slice(appJs.indexOf('es.addEventListener("ui-command"'));
    expect(uiCmdBlock).not.toContain("state.lastCausalCutSeq");
    // Never fabricate +1 causalCutSeq on passive reloads, never broadcast to "*"
    expect(appJs).not.toContain("(state.lastCausalCutSeq ?? 0) + 1");
    expect(appJs).not.toContain('Number(res.headers.get("x-causal-cut-seq"))');
    expect(appJs).not.toContain(', "*"');
  });

  test("HTTP contract serves manifest, all Ring-1 readEndpoints (200), non-inflating causalCutSeq, and canvas-stage embed", async () => {
    const [manifestRes, embedRes, standaloneRes, cssRes, jsRes] = await Promise.all([
      fetch(`${running.url}/api/moore/object-manifest`),
      fetch(`${running.url}/?embed=canvas-stage&theme=light`),
      fetch(`${running.url}/`),
      fetch(`${running.url}/assets/styles.css`),
      fetch(`${running.url}/assets/app.js`),
    ]);

    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("vary")).toContain("Origin");
    expect(manifestRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(manifestRes.headers.get("cache-control")).toBe("no-cache");
    expect(manifestRes.headers.get("x-omf-schema-version")).toBe("1.1.0");
    const manifestEtag = manifestRes.headers.get("etag") || "";
    expect(manifestEtag).toMatch(/^"[a-f0-9]{24}"$/);

    // HEAD /api/moore/object-manifest + 304 Not Modified (W/ vs w/) + CORS canonicalization & trailing-slash rejection
    const [
      headManifestRes,
      notModRes,
      weakUpperRes,
      weakLowerRes,
      staleEtagRes,
      ipv6CorsRes,
      upperCorsRes,
      defaultPortCorsRes,
      trailingSlashCorsRes,
      trailingSlashPostRes,
      evilCorsRes,
    ] = await Promise.all([
      fetch(`${running.url}/api/moore/object-manifest`, { method: "HEAD" }),
      fetch(`${running.url}/api/moore/object-manifest`, { headers: { "if-none-match": manifestEtag } }),
      fetch(`${running.url}/api/moore/object-manifest`, { headers: { "if-none-match": `W/${manifestEtag}` } }),
      fetch(`${running.url}/api/moore/object-manifest`, { headers: { "if-none-match": `w/${manifestEtag}` } }),
      fetch(`${running.url}/api/moore/object-manifest`, { headers: { "if-none-match": '"000000000000000000000000"' } }),
      fetch(`${running.url}/api/automaton/list`, { headers: { origin: "http://[::1]:4132" } }),
      fetch(`${running.url}/api/automaton/list`, { headers: { origin: "HTTP://LOCALHOST:4132" } }),
      fetch(`${running.url}/api/automaton/list`, { headers: { origin: "http://localhost:80" } }),
      fetch(`${running.url}/api/automaton/list`, { headers: { origin: "http://127.0.0.1:4132/" } }),
      fetch(`${running.url}/api/automaton/step`, {
        method: "POST",
        headers: { origin: "http://127.0.0.1:4132/", "content-type": "application/json", ...running.authHeaders },
        body: "{}",
      }),
      fetch(`${running.url}/api/automaton/list`, { headers: { origin: "https://evil.example" } }),
    ]);
    expect(headManifestRes.status).toBe(200);
    expect(headManifestRes.headers.get("etag")).toBe(manifestEtag);
    expect(headManifestRes.headers.get("vary")).toContain("Origin");
    expect(headManifestRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(headManifestRes.headers.get("x-omf-schema-version")).toBe("1.1.0");
    expect(headManifestRes.headers.get("access-control-expose-headers")).toBe(
      "etag, x-causal-cut-seq, x-omf-schema-version",
    );
    expect(Number(headManifestRes.headers.get("content-length"))).toBeGreaterThan(0);
    expect(await headManifestRes.text()).toBe("");
    expect(notModRes.status).toBe(304);
    expect(notModRes.headers.get("etag")).toBe(manifestEtag);
    expect(notModRes.headers.get("vary")).toContain("Origin");
    expect(await notModRes.text()).toBe("");
    expect(weakUpperRes.status).toBe(304);
    expect(weakLowerRes.status).toBe(200);
    expect(staleEtagRes.status).toBe(200);
    expect(ipv6CorsRes.headers.get("access-control-allow-origin")).toBe("http://[::1]:4132");
    expect(ipv6CorsRes.headers.get("access-control-expose-headers")).toBe(
      "etag, x-causal-cut-seq, x-omf-schema-version",
    );
    expect(ipv6CorsRes.headers.get("vary")).toContain("Origin");
    expect(ipv6CorsRes.headers.get("cache-control")).toBe("no-store");
    expect(ipv6CorsRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(upperCorsRes.headers.get("access-control-allow-origin")).toBe("http://localhost:4132");
    expect(defaultPortCorsRes.headers.get("access-control-allow-origin")).toBe("http://localhost");
    expect(trailingSlashCorsRes.headers.get("access-control-allow-origin")).toBeNull();
    expect(trailingSlashPostRes.status).toBe(403);
    expect(evilCorsRes.headers.get("access-control-allow-origin")).toBeNull();
    expect(evilCorsRes.headers.get("vary")).toContain("Origin");

    const manifest = (await manifestRes.json()) as Record<string, any>;
    expect(manifest.schemaVersion).toBe("1.1.0");
    expect(manifest.canvasStageEmbedPath).toBe("/?embed=canvas-stage");
    expect(manifest.strictRepoOwnershipOnly).toBe(true);
    expect(manifest.subObjects.length).toBe(7);
    expect(manifest.ring1Companions.length).toBe(4);

    // Every Ring-1 companion readEndpoint returns live HTTP 200 JSON
    const uniqueEndpoints = Array.from(new Set(manifest.ring1Companions.map((c: any) => String(c.readEndpoint))));
    for (const ep of uniqueEndpoints) {
      const epRes = await fetch(`${running.url}${ep}`);
      expect(epRes.status).toBe(200);
      const epJson = (await epRes.json()) as Record<string, unknown>;
      expect(epJson.ok).toBe(true);
    }

    // GET & HEAD /api/automaton/list symmetry + non-inflating causalCutSeq across consecutive reads
    const [list1Res, list2Res, headListRes] = await Promise.all([
      fetch(`${running.url}/api/automaton/list`),
      fetch(`${running.url}/api/automaton/list`),
      fetch(`${running.url}/api/automaton/list`, { method: "HEAD" }),
    ]);
    expect(list1Res.status).toBe(200);
    expect(list2Res.status).toBe(200);
    expect(headListRes.status).toBe(200);
    const list1Text = await list1Res.text();
    const list1 = JSON.parse(list1Text) as Record<string, any>;
    const list2 = (await list2Res.json()) as Record<string, any>;
    expect(typeof list1.causalCutSeq).toBe("number");
    expect(list2.causalCutSeq).toBe(list1.causalCutSeq);
    expect(list1Res.headers.get("x-causal-cut-seq")).toBe(String(list1.causalCutSeq));
    expect(headListRes.headers.get("x-causal-cut-seq")).toBe(String(list1.causalCutSeq));
    expect(headListRes.headers.get("cache-control")).toBe("no-store");
    expect(headListRes.headers.get("vary")).toContain("Origin");
    expect(headListRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Number(headListRes.headers.get("content-length"))).toBe(Buffer.byteLength(list1Text));
    expect(await headListRes.text()).toBe("");

    // Cross-origin OPTIONS preflight delegation: loopback allowed with HEAD & if-none-match; non-loopback 403 without ACAO
    for (const preflightPath of [
      "/api/moore/object-manifest",
      "/api/automaton/list",
      "/api/reverse/dispatch",
      "/api/omc/catalog",
      "/api/step/queue",
    ]) {
      const [okPre, badPre] = await Promise.all([
        fetch(`${running.url}${preflightPath}`, {
          method: "OPTIONS",
          headers: { origin: "http://127.0.0.1:4132" },
        }),
        fetch(`${running.url}${preflightPath}`, {
          method: "OPTIONS",
          headers: { origin: "https://evil.example" },
        }),
      ]);
      expect(okPre.status).toBe(204);
      expect(okPre.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:4132");
      expect(okPre.headers.get("access-control-allow-methods")).toContain("HEAD");
      expect(okPre.headers.get("access-control-allow-headers")).toContain("if-none-match");
      expect(okPre.headers.get("vary")).toBe(
        "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
      );
      expect(badPre.status).toBe(403);
      expect(badPre.headers.get("access-control-allow-origin")).toBeNull();
      expect(badPre.headers.get("vary")).toBe(
        "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
      );
    }

    // Real mutation increments authoritative causalCutSeq and subsequent passive read reflects new value
    const stepRes = await fetch(`${running.url}/api/automaton/step`, {
      method: "POST",
      headers: { "content-type": "application/json", ...running.authHeaders },
      body: JSON.stringify({ automatonId: list1.active.automatonId }),
    });
    expect(stepRes.status).toBe(200);
    const stepData = (await stepRes.json()) as Record<string, any>;
    expect(stepData.causalCutSeq).toBeGreaterThan(list1.causalCutSeq);

    const list3 = (await fetch(`${running.url}/api/automaton/list`).then((r) => r.json())) as Record<string, any>;
    expect(list3.causalCutSeq).toBe(stepData.causalCutSeq);

    // Embed & standalone HTML + assets
    expect(embedRes.status).toBe(200);
    const embedHtml = await embedRes.text();
    expect(embedHtml).toContain('<script src="/assets/bootstrap.js"></script>');
    const bootstrapRes = await fetch(`${running.url}/assets/bootstrap.js`);
    expect(bootstrapRes.status).toBe(200);
    expect(await bootstrapRes.text()).toContain('setAttribute("data-embed", embed)');
    expect(embedHtml).toContain('class="canvas-toolbar"');
    expect(embedHtml).toContain('id="svg-stage"');
    expect(embedHtml).toContain('id="graph-dialog"');
    expect(embedHtml).toContain('id="toast-region"');

    expect(standaloneRes.status).toBe(200);
    const standaloneHtml = await standaloneRes.text();
    expect(standaloneHtml).toContain('class="topbar"');
    expect(standaloneHtml).toContain('class="nl-author-bar"');
    expect(standaloneHtml).toContain('id="inspector-panel"');

    expect(cssRes.status).toBe(200);
    expect(await cssRes.text()).toContain('[data-embed="canvas-stage"]');

    expect(jsRes.status).toBe(200);
    expect(await jsRes.text()).toContain("bindParentOriginHandshake");
  });
});
