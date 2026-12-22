// windows-hide-guard: exempt-test-fixture
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CdpSnapshotStore,
  cdpCompareStates,
  cdpInspectUrl,
  cdpTraceInteraction,
  exportOverlayHtml,
} from "../src/cdp-xray-engine.ts";

function renderTestPage(url: URL): string {
  const theme = url.searchParams.get("theme") || "dark";
  const shifted = url.searchParams.get("variant") === "shifted";
  const emitWarn = url.searchParams.get("warn") === "1";
  const bg = theme === "light" ? "#f8fafc" : "#0f172a";
  const fg = theme === "light" ? "#0f172a" : "#e2e8f0";
  const lowContrastFg = theme === "light" ? "#e2e8f0" : "#1e293b";

  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CDP Live Fixture (${theme})</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: ${bg}; color: ${fg}; padding: 16px; }
    .topbar { display: flex; justify-content: space-between; align-items: center; position: relative; z-index: 10; padding: 12px; border: 1px solid #475569; }
    .shift-banner { display: ${shifted ? "block" : "none"}; height: 64px; margin-bottom: 16px; background: #0284c7; color: #ffffff; padding: 12px; }
    .grid-deck { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 16px; }
    .card { padding: 12px; border: 1px solid #475569; border-radius: 8px; }
    .overflow-box { width: 160px; overflow: hidden; white-space: nowrap; border: 1px solid #f43f5e; padding: 6px; }
    .overflow-inner { width: 420px; }
    .tiny-btn { width: 16px; height: 16px; padding: 0; font-size: 9px; }
    .low-contrast { color: ${lowContrastFg}; background: ${bg}; }
    .floating-modal { position: fixed; right: 20px; bottom: 20px; z-index: 42; padding: 10px 14px; background: #1e293b; color: #f8fafc; border: 1px solid #38bdf8; }
    #mutation-list { margin-top: 12px; display: flex; flex-direction: column; gap: 6px; }
    .mut-item { padding: 8px; border: 1px solid #10b981; }
  </style>
</head>
<body>
  <div class="shift-banner" id="shift-banner">Theme Variant Shift Banner</div>
  <header class="topbar" id="fixture-header">
    <h1>CDP Visual X-Ray Live Fixture</h1>
    <button type="button" id="mutate-btn" data-state="idle">Trigger DOM Mutation</button>
    <button type="button" class="tiny-btn" id="tiny-hit" aria-label="Compact icon action">x</button>
  </header>
  <main class="grid-deck" id="main-grid">
    <section class="card">
      <h2>Overflow &amp; Clipping Probe</h2>
      <div class="overflow-box" id="overflow-probe">
        <div class="overflow-inner">Intentional horizontal overflow content exceeding 160px container width for CDP audit verification.</div>
      </div>
    </section>
    <section class="card">
      <h2>Contrast Probe</h2>
      <p class="low-contrast" id="contrast-probe">Low contrast diagnostic sample text</p>
    </section>
    <section class="card">
      <h2>Mutation Sandbox</h2>
      <div id="mutation-list" data-count="0"></div>
    </section>
  </main>
  <aside class="floating-modal" id="z-layer-modal">Top Z-Layer (42)</aside>
  <script>
    ${emitWarn ? 'console.warn("CDP_FIXTURE_SYNTHETIC_WARNING");' : ""}
    document.getElementById("mutate-btn").addEventListener("click", function () {
      var btn = document.getElementById("mutate-btn");
      btn.setAttribute("data-state", "mutated");
      btn.textContent = "DOM Mutated";
      var list = document.getElementById("mutation-list");
      list.setAttribute("data-count", "3");
      for (var i = 1; i <= 3; i++) {
        var row = document.createElement("div");
        row.className = "mut-item";
        row.id = "mut-row-" + i;
        row.textContent = "Injected DOM node #" + i;
        list.appendChild(row);
      }
      // Force synchronous layout read to ensure CDP LayoutCount increments measurably
      void list.offsetHeight;
    });
  </script>
</body>
</html>`;
}

function isPngBase64(b64: string): boolean {
  const buf = Buffer.from(b64, "base64");
  return buf.length > 100 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

describe("OMC + AGY Real Chrome DevTools Protocol (CDP) Visual Debugger", () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = "";
  let tempDir = "";
  let testDbPath = "";

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "cdp-xray-test-"));
    testDbPath = join(tempDir, "cdp-test.sqlite");
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        return new Response(renderTestPage(url), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    try {
      server?.stop(true);
    } catch {}
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("cdpInspectUrl captures real CDP metrics, dual screenshots, X-Ray audit, and persists to SQLite WAL", async () => {
    const snap = await cdpInspectUrl(`${baseUrl}/?theme=dark&warn=1`, {
      dbPath: testDbPath,
      includeCompact: true,
    });

    console.log("[REAL CDP INSPECT]", snap.summary);
    expect(snap.id).toMatch(/^xray-/);
    expect(snap.metrics.nodes).toBeGreaterThan(10);
    expect(snap.metrics.layoutCount).toBeGreaterThanOrEqual(1);
    expect(snap.metrics.recalcStyleCount).toBeGreaterThanOrEqual(1);
    expect(snap.metrics.jsHeapUsedSize).toBeGreaterThan(100_000);

    // Dual-viewport real CDP PNG screenshots
    expect(snap.desktop.width).toBe(1280);
    expect(snap.desktop.height).toBe(800);
    expect(isPngBase64(snap.desktop.screenshotBase64)).toBe(true);
    expect(snap.compact).not.toBeNull();
    expect(snap.compact!.width).toBe(420);
    expect(snap.compact!.height).toBe(720);
    expect(isPngBase64(snap.compact!.screenshotBase64)).toBe(true);

    // Real X-Ray audit detections
    expect(snap.desktop.xRayBoxes.length).toBeGreaterThan(5);
    expect(snap.desktop.audit.flexGridContainers).toBeGreaterThanOrEqual(2);
    expect(snap.desktop.audit.maxZIndex).toBeGreaterThanOrEqual(42);
    expect(snap.desktop.audit.overflowOffenders).toBeGreaterThanOrEqual(1);
    expect(snap.desktop.audit.clippedElements).toBeGreaterThanOrEqual(1);
    expect(snap.desktop.audit.smallHitTargets).toBeGreaterThanOrEqual(1);
    expect(snap.desktop.audit.lowContrastRisks).toBeGreaterThanOrEqual(1);

    // Real CDP network + console events
    expect(snap.networkRequests.length).toBeGreaterThanOrEqual(1);
    expect(snap.networkRequests.some((r) => r.status === 200)).toBe(true);
    expect(snap.consoleErrors.some((c) => c.text.includes("CDP_FIXTURE_SYNTHETIC_WARNING"))).toBe(true);

    // SQLite WAL persistence + standalone overlay HTML export
    const store = new CdpSnapshotStore(testDbPath);
    try {
      const list = store.listSnapshots(10);
      expect(list.some((s) => s.id === snap.id)).toBe(true);
    } finally {
      store.close();
    }

    const outHtmlPath = join(tempDir, "exported-xray.html");
    const exported = exportOverlayHtml(snap.id, { dbPath: testDbPath, outputPath: outHtmlPath });
    expect(exported.bytes).toBeGreaterThan(10_000);
    expect(existsSync(outHtmlPath)).toBe(true);
    expect(exported.html).toContain("cdp-bootstrap-data");
    expect(exported.html).toContain(snap.id);
  }, 30000);

  test("cdpCompareStates diffs two real CDP states and detects layout shifts", async () => {
    const cmp = await cdpCompareStates(`${baseUrl}/?theme=dark`, `${baseUrl}/?theme=light&variant=shifted`, {
      dbPath: testDbPath,
    });

    console.log("[REAL CDP COMPARE]", cmp.summary);
    expect(cmp.id).toMatch(/^cmp-/);
    expect(cmp.layoutShifts.length).toBeGreaterThan(0);
    expect(cmp.layoutShifts.some((s) => Math.abs(s.dy) >= 40)).toBe(true);
    expect(isPngBase64(cmp.screenshotABase64)).toBe(true);
    expect(isPngBase64(cmp.screenshotBBase64)).toBe(true);
  }, 30000);

  test("cdpTraceInteraction captures real MutationObserver diffs, layout delta, and before/after CDP PNGs", async () => {
    const trace = await cdpTraceInteraction(`${baseUrl}/?theme=dark`, "#mutate-btn", {
      dbPath: testDbPath,
    });

    console.log("[REAL CDP TRACE]", trace.summary);
    expect(trace.id).toMatch(/^trace-/);
    expect(trace.clicked).toBe(true);
    expect(trace.mutationSummary.total).toBeGreaterThanOrEqual(4);
    expect(trace.mutationSummary.addedNodes).toBeGreaterThanOrEqual(3);
    expect(trace.mutationSummary.attributes).toBeGreaterThanOrEqual(2);
    expect(trace.metricDeltas.nodes).toBeGreaterThan(0);
    expect(trace.metricDeltas.layoutCount).toBeGreaterThanOrEqual(1);
    expect(isPngBase64(trace.beforeScreenshotBase64)).toBe(true);
    expect(isPngBase64(trace.afterScreenshotBase64)).toBe(true);
  }, 30000);

  test("stdio MCP server handles initialize, tools/list, resources/read (Antigravity UI), and real cdp_xray_url call", async () => {
    const mcpScript = resolve(import.meta.dir, "../scripts/cdp-debugger-mcp.mjs");
    const proc = Bun.spawn(["bun", mcpScript], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        CDP_DEBUGGER_DB_PATH: testDbPath,
      },
    });

    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const responses: any[] = [];

    async function readNextResponse(): Promise<any> {
      while (true) {
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const parsed = JSON.parse(line);
          responses.push(parsed);
          return parsed;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("MCP stdout closed before response");
        buf += decoder.decode(value, { stream: true });
      }
    }

    function send(msg: Record<string, unknown>) {
      proc.stdin.write(JSON.stringify(msg) + "\n");
    }

    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {} } });
      const initRes = await readNextResponse();
      expect(initRes.id).toBe(1);
      expect(initRes.result.serverInfo.name).toBe("omc-cdp-visual-debugger");
      expect(initRes.result.capabilities.resources).toBeDefined();

      send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      const listRes = await readNextResponse();
      const toolNames = listRes.result.tools.map((t: any) => t.name);
      expect(toolNames).toEqual([
        "cdp_xray_url",
        "cdp_compare_states",
        "cdp_trace_interaction",
        "cdp_list_snapshots",
        "cdp_export_overlay_html",
        "reverse_drive_automaton",
      ]);

      send({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "ui://cdp-visual-debugger/app.html" } });
      const resRead = await readNextResponse();
      expect(resRead.result.contents[0].uri).toBe("ui://cdp-visual-debugger/app.html");
      expect(resRead.result.contents[0].text).toContain("AGY CDP Visual X-Ray Debugger");

      send({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "cdp_xray_url",
          arguments: { url: `${baseUrl}/?theme=light`, includeCompact: false, includeScreenshots: false },
        },
      });
      const callRes = await readNextResponse();
      expect(callRes.result.isError).toBeUndefined();
      const payload = JSON.parse(callRes.result.content[0].text);
      expect(payload.ok).toBe(true);
      expect(payload.snapshot.metrics.nodes).toBeGreaterThan(10);
      expect(payload.snapshot.desktop.audit.overflowOffenders).toBeGreaterThanOrEqual(1);
      console.log("[REAL MCP cdp_xray_url]", payload.snapshot.summary);
    } finally {
      proc.stdin.end();
      await proc.exited;
    }
  }, 30000);
});
