// windows-hide-guard: exempt-test-fixture
import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT_ID = "00000000-0000-0000-0000-000000000099"; // non-RFC-4122-variant UUID accepted by UUID_SCHEMA
const CHILD_ID = "20000000-0000-4000-8000-000000000099";
const REPO_ROOT = path.resolve(import.meta.dir, "..");
const SERVER_BUNDLE = path.join(REPO_ROOT, "dist", "server.mjs");
const LAUNCHER_PS1 = path.join(REPO_ROOT, "bin", "gobp-launcher.ps1");

const tempDirs: string[] = [];

function makeTempFixture(dirSuffix = ""): { base: string; dataDir: string; brainDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-mcp-"));
  tempDirs.push(base);
  const dataDir = path.join(base, dirSuffix ? `data ${dirSuffix}` : "data");
  const brainDir = path.join(base, "brain");
  const rootLogs = path.join(brainDir, ROOT_ID, ".system_generated", "logs");
  const childLogs = path.join(brainDir, CHILD_ID, ".system_generated", "logs");
  fs.mkdirSync(rootLogs, { recursive: true });
  fs.mkdirSync(childLogs, { recursive: true });

  fs.writeFileSync(
    path.join(rootLogs, "transcript.jsonl"),
    [
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-19T12:00:00Z",
        model: "gemini-3-pro",
        tool_calls: [{ name: "invoke_subagent", args: { TypeName: '"qa-reviewer"', Role: '"PR QA Lead"' } }],
      }),
      JSON.stringify({
        type: "GENERIC",
        created_at: "2026-12-19T12:00:01Z",
        content: `Created the following subagent: {"conversationId":"${CHILD_ID}","workspaceUris":[]}`,
      }),
    ].join("\n") + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(childLogs, "transcript.jsonl"),
    `${JSON.stringify({ type: "PLANNER_RESPONSE", created_at: "2026-12-19T12:00:02Z" })}\n`,
    "utf8",
  );

  return { base, dataDir, brainDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("dist/server.mjs stdio MCP integration", () => {
  test("serves offline ui:// resource with CSP+clipboardWrite, Zod jitless preamble, annotations, UUID regex, and partial upsert preservation", async () => {
    const fx = makeTempFixture();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_BUNDLE, `--data_dir=${fx.dataDir}`, `--brain_dir=${fx.brainDir}`],
      env: { ...process.env, DO_NOT_TRACK: "1" } as Record<string, string>,
    });
    const client = new Client({ name: "gobp-test-client", version: "0.1.0" });

    try {
      await client.connect(transport);

      const resRead = await client.readResource({ uri: "ui://orchestrator-backlog/app.html" });
      const content = resRead.contents[0] as {
        uri: string;
        mimeType?: string;
        text?: string;
        _meta?: {
          ui?: { prefersBorder?: boolean; permissions?: Record<string, unknown>; csp?: Record<string, unknown[]> };
        };
      };
      expect(content.mimeType).toBe("text/html;profile=mcp-app");
      expect(Buffer.byteLength(content.text!, "utf8")).toBeLessThan(1024 * 1024);
      expect(content._meta?.ui?.prefersBorder).toBe(false);
      expect(content._meta?.ui?.csp?.connectDomains).toEqual([]);
      expect(content._meta?.ui?.csp?.resourceDomains).toEqual([]);
      expect(content._meta?.ui?.csp?.frameDomains).toEqual([]);
      expect(content._meta?.ui?.csp?.baseUriDomains).toEqual([]);
      expect(content._meta?.ui?.permissions?.clipboardWrite).toEqual({});
      // Verify Zod v4 jitless preamble runs before Function("") probe
      const preambleIdx = content.text!.indexOf("globalThis.__zod_globalConfig");
      const probeIdx = content.text!.indexOf('Function("")');
      expect(preambleIdx).toBeGreaterThan(-1);
      if (probeIdx !== -1) {
        expect(preambleIdx).toBeLessThan(probeIdx);
      }

      const toolList = await client.listTools();
      const byName = new Map(toolList.tools.map((t) => [t.name, t]));
      for (const readOnlyName of [
        "open_orchestrator_panel",
        "app_list_sessions",
        "app_get_session_tree",
        "app_get_agent_proof",
        "app_list_backlog",
        "app_resolve_recipient",
      ]) {
        const tool = byName.get(readOnlyName) as { annotations?: { readOnlyHint?: boolean } };
        expect(tool?.annotations?.readOnlyHint).toBe(true);
      }

      const openTool = byName.get("open_orchestrator_panel") as { _meta?: Record<string, any> } | undefined;
      expect(openTool?._meta?.ui?.resourceUri).toBe("ui://orchestrator-backlog/app.html");
      const entrypoints = openTool?._meta?.["com.google.antigravity/ui"]?.entrypoints as Array<{
        type: string;
        title?: string;
      }>;
      // open_orchestrator_panel is the single global sidebar entry; aux_pane entries live on the per-view tools
      expect(entrypoints).toEqual([{ type: "global", title: "Orchestrators & Backlog" }]);

      // Entrypoint launch with `{}` succeeds even with non-RFC-4122-variant UUID root
      const openRes = await client.callTool({ name: "open_orchestrator_panel", arguments: {} });
      expect(openRes.isError).toBeFalsy();
      const openSc = openRes.structuredContent as { activeSessionId: string; tree: { stats: { nodeCount: number } } };
      expect(openSc.activeSessionId).toBe(ROOT_ID);
      expect(openSc.tree.stats.nodeCount).toBe(2);

      // Proof packet lookup with non-RFC-4122 UUID
      const proofRes = await client.callTool({
        name: "app_get_agent_proof",
        arguments: { sessionId: ROOT_ID, conversationId: CHILD_ID },
      });
      expect(proofRes.isError).toBeFalsy();
      const proofSc = proofRes.structuredContent as {
        proof: { conversationId: string; invocationProof?: { sha256ExcerptHash: string } };
      };
      expect(proofSc.proof.invocationProof?.sha256ExcerptHash).toMatch(/^[0-9a-f]{64}$/);

      // Upsert with target recipient then partial update without recipient -> preserved!
      const upsertRes = await client.callTool({
        name: "app_upsert_backlog_item",
        arguments: {
          title: "Targeted Draft",
          body: "Check offline build",
          kind: "prompt",
          status: "held",
          tags: ["qa"],
          recipient: {
            mode: "target",
            conversationId: CHILD_ID,
            role: "PR QA Lead",
            typeName: "qa-reviewer",
            syntaxToken: "[PR QA Lead]",
          },
        },
      });
      const itemId = (upsertRes.structuredContent as { item: { id: string } }).item.id;
      const partialRes = await client.callTool({
        name: "app_upsert_backlog_item",
        arguments: { id: itemId, title: "Targeted Draft", body: "Updated body", status: "draft" },
      });
      const partialItem = (partialRes.structuredContent as { item: { recipient: { mode: string; conversationId?: string } } }).item;
      expect(partialItem.recipient.mode).toBe("target");
      expect(partialItem.recipient.conversationId).toBe(CHILD_ID);

      expect((await client.callTool({ name: "app_delete_backlog_item", arguments: { id: itemId } })).isError).toBeFalsy();

      // Verify Pass 6 export/import backup tools metadata & preview/merge roundtrip
      const expMeta = byName.get("app_export_backlog") as { annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { visibility?: string[] } } };
      expect(expMeta?.annotations?.readOnlyHint).toBe(true);
      expect(expMeta?._meta?.ui?.visibility).toEqual(["app"]);
      const impMeta = byName.get("app_import_backlog") as { _meta?: { ui?: { visibility?: string[] } } };
      expect(impMeta?._meta?.ui?.visibility).toEqual(["app"]);

      const expRes = await client.callTool({ name: "app_export_backlog", arguments: {} });
      expect(expRes.isError).toBeFalsy();
      const backupJson = JSON.stringify({
        schemaVersion: 1,
        items: [{ id: "backup-item-1", kind: "note", title: "From Backup", body: "safe merge", status: "held", tags: ["bkp"] }],
      });
      const prevRes = await client.callTool({ name: "app_import_backlog", arguments: { rawJson: backupJson, mode: "preview" } });
      expect((prevRes.structuredContent as { applied: boolean; newIds: string[] }).applied).toBe(false);
      expect((prevRes.structuredContent as { newIds: string[] }).newIds).toEqual(["backup-item-1"]);
      const mergeRes = await client.callTool({ name: "app_import_backlog", arguments: { rawJson: backupJson, mode: "merge" } });
      expect((mergeRes.structuredContent as { applied: boolean; newIds: string[] }).applied).toBe(true);
      expect((await client.callTool({ name: "app_delete_backlog_item", arguments: { id: "backup-item-1" } })).isError).toBeFalsy();

      // Verify 12-mode stall detection & recovery plan tools metadata and execution
      const detectMeta = byName.get("app_detect_stalls") as { annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { visibility?: string[] } } };
      expect(detectMeta?.annotations?.readOnlyHint).toBe(true);
      expect(detectMeta?._meta?.ui?.visibility).toEqual(["model", "app"]);
      const planMeta = byName.get("app_build_stall_recovery_plan") as { annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { visibility?: string[] } } };
      expect(planMeta?.annotations?.readOnlyHint).toBe(true);
      expect(planMeta?._meta?.ui?.visibility).toEqual(["model", "app"]);

      const stallRes = await client.callTool({
        name: "app_detect_stalls",
        arguments: { sessionId: ROOT_ID, includeTaxonomy: true },
      });
      expect(stallRes.isError).toBeFalsy();
      const stallSc = stallRes.structuredContent as { totalNodes: number; taxonomy?: unknown[] };
      expect(stallSc.totalNodes).toBe(2);
      expect(stallSc.taxonomy?.length).toBe(12);

      const planRes = await client.callTool({
        name: "app_build_stall_recovery_plan",
        arguments: { sessionId: ROOT_ID, spawnScope: "new-session" },
      });
      expect(planRes.isError).toBeFalsy();
      const planSc = planRes.structuredContent as { spawnScope: string; directive: string };
      expect(planSc.spawnScope).toBe("new-session");
      expect(planSc.directive).toContain("debug-investigator");
      expect(planSc.directive).toContain("PROMPT-INJECTION DEFENSE");

      // Strict nowIso validation rejects non-ISO timestamps
      const badIsoRes = await client.callTool({
        name: "app_detect_stalls",
        arguments: { sessionId: ROOT_ID, nowIso: "2026-02-30T00:00:00Z" },
      });
      expect(badIsoRes.isError).toBe(true);

      // Verify Scoped Review, QA Pipeline & Spawn-Policy Objects tools
      const getRevMeta = byName.get("app_get_review_settings") as { annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { visibility?: string[] } } };
      expect(getRevMeta?.annotations?.readOnlyHint).toBe(true);
      expect(getRevMeta?._meta?.ui?.visibility).toEqual(["model", "app"]);
      expect((byName.get("app_upsert_review_settings") as { _meta?: { ui?: { visibility?: string[] } } })?._meta?.ui?.visibility).toEqual(["app"]);
      expect((byName.get("app_delete_review_settings") as { _meta?: { ui?: { visibility?: string[] } } })?._meta?.ui?.visibility).toEqual(["app"]);

      const upsertRev = await client.callTool({
        name: "app_upsert_review_settings",
        arguments: {
          scopeType: "session",
          scopeId: ROOT_ID,
          preset: "fast-3-pass",
          patch: { spawnPolicy: { maxChildSubagents: 5, handoffRule: "parent-relay-only" } },
        },
      });
      expect(upsertRev.isError).toBeFalsy();
      const upsertRevSc = upsertRev.structuredContent as { spawnCharter: string };
      expect(upsertRevSc.spawnCharter).toContain("maxChildren=5");
      expect(upsertRevSc.spawnCharter).toContain("requireDesigner=true");
      expect(upsertRevSc.spawnCharter).toContain("requireFrontend=true");

      const getRev = await client.callTool({
        name: "app_get_review_settings",
        arguments: { sessionId: ROOT_ID, includeCharterForScopeId: ROOT_ID },
      });
      expect(getRev.isError).toBeFalsy();
      const getRevSc = getRev.structuredContent as {
        effectiveByScopeId: Record<string, { effective: { ralphLoop: { minRounds: number } } }>;
        spawnCharter: string;
      };
      expect(getRevSc.effectiveByScopeId[ROOT_ID]?.effective.ralphLoop.minRounds).toBe(3);
      expect(getRevSc.spawnCharter).toContain("fast-3-pass");

      const delRev = await client.callTool({
        name: "app_delete_review_settings",
        arguments: { scopeType: "session", scopeId: ROOT_ID },
      });
      expect((delRev.structuredContent as { deleted: boolean }).deleted).toBe(true);
    } finally {
      await client.close();
    }
  }, 20_000);

  test("rejects GOBP_APP_HTML escaping pluginRoot or non-.html extensions", async () => {
    const fx = makeTempFixture();
    const outsideHtml = path.join(fx.base, "evil.html");
    fs.writeFileSync(outsideHtml, "<html></html>", "utf8");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_BUNDLE, `--data_dir=${fx.dataDir}`, `--brain_dir=${fx.brainDir}`],
      env: { ...process.env, DO_NOT_TRACK: "1", GOBP_APP_HTML: outsideHtml } as Record<string, string>,
    });
    const client = new Client({ name: "gobp-escape-client", version: "0.1.0" });
    try {
      await client.connect(transport);
      let caughtMsg = "";
      try {
        await client.readResource({ uri: "ui://orchestrator-backlog/app.html" });
      } catch (err) {
        caughtMsg = err instanceof Error ? err.message : String(err);
      }
      expect(caughtMsg).toMatch(/escapes allowed roots/i);
    } finally {
      await client.close();
    }

    const nonHtml = path.join(REPO_ROOT, "README.md");
    const transport2 = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_BUNDLE, `--data_dir=${fx.dataDir}`, `--brain_dir=${fx.brainDir}`],
      env: { ...process.env, DO_NOT_TRACK: "1", GOBP_APP_HTML: nonHtml } as Record<string, string>,
    });
    const client2 = new Client({ name: "gobp-ext-client", version: "0.1.0" });
    try {
      await client2.connect(transport2);
      let caughtMsg = "";
      try {
        await client2.readResource({ uri: "ui://orchestrator-backlog/app.html" });
      } catch (err) {
        caughtMsg = err instanceof Error ? err.message : String(err);
      }
      expect(caughtMsg).toMatch(/\.html or \.htm/i);
    } finally {
      await client2.close();
    }
  }, 15_000);

  test("enforces <= 900 KiB cap with truncated=true on large backlogs", async () => {
    const fx = makeTempFixture();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_BUNDLE, `--data_dir=${fx.dataDir}`, `--brain_dir=${fx.brainDir}`],
      env: { ...process.env, DO_NOT_TRACK: "1" } as Record<string, string>,
    });
    const client = new Client({ name: "gobp-cap-client", version: "0.1.0" });
    try {
      await client.connect(transport);
      const hugeBody = "A".repeat(48 * 1024);
      for (let i = 0; i < 24; i++) {
        await client.callTool({
          name: "app_upsert_backlog_item",
          arguments: { title: `Large ${i}`, body: hugeBody },
        });
      }
      const openRes = await client.callTool({ name: "open_orchestrator_panel", arguments: {} });
      const sc = openRes.structuredContent as { truncated?: boolean; backlogCount: number };
      expect(sc.backlogCount).toBe(24);
      expect(sc.truncated).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(sc), "utf8")).toBeLessThanOrEqual(900 * 1024);

      // Shared payload builder keeps view routing intact under trajectory-cap shedding
      const backlogRes = await client.callTool({ name: "open_backlog_panel", arguments: {} });
      const backlogSc = backlogRes.structuredContent as { truncated?: boolean; backlogCount: number; view: string; defaultTab: string };
      expect(backlogSc.view).toBe("backlog");
      expect(backlogSc.defaultTab).toBe("backlog");
      expect(backlogSc.backlogCount).toBe(24);
      expect(backlogSc.truncated).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(backlogSc), "utf8")).toBeLessThanOrEqual(900 * 1024);
    } finally {
      await client.close();
    }
  }, 15_000);

  test("bin/gobp-launcher.ps1 handles spaces, '&', trailing backslash, and piped initialize+EOF flush", async () => {
    if (process.platform !== "win32") return;
    const fx = makeTempFixture("A & B Co");
    const trailingDataDir = `${fx.dataDir}\\`;
    const transport = new StdioClientTransport({
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        LAUNCHER_PS1,
        "-DataDir",
        trailingDataDir,
        "-BrainDir",
        `${fx.brainDir}\\`,
      ],
      env: { ...process.env, DO_NOT_TRACK: "1" } as Record<string, string>,
    });
    const client = new Client({ name: "gobp-ps1-client", version: "0.1.0" });
    try {
      await client.connect(transport);
      const res = await client.callTool({
        name: "app_upsert_backlog_item",
        arguments: { title: "Ampersand Test", body: "Spaces & ampersands & trailing slash survived!" },
      });
      expect(res.isError).toBeFalsy();
      expect(fs.existsSync(path.join(fx.dataDir, "backlog.json"))).toBe(true);
    } finally {
      await client.close();
    }

    // Verify piped initialize + immediate EOF flushes JSON-RPC response before stdin-end exit
    const initPayload =
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "eof-test", version: "0.1.0" },
        },
      }) + "\n";
    const proc = Bun.spawn([process.execPath, SERVER_BUNDLE, `--data_dir=${fx.dataDir}`, `--brain_dir=${fx.brainDir}`], {
      stdin: new TextEncoder().encode(initPayload),
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdoutText = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    expect(exitCode).toBe(0);
    expect(stdoutText).toContain('"result"');
    expect(stdoutText).toContain("orchestrator-backlog");

    // Verify literal %~dp0 batch-relative shim expansion (safe even when dir contains '$')
    const launcherText = fs.readFileSync(LAUNCHER_PS1, "utf8");
    expect(launcherText).toContain("[Regex]::Replace($shimText, '%~dp0[\\\\/]?', { $shimDir }, 'IgnoreCase')");
    const dp0Check = Bun.spawnSync([
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$shim='C:\\tools\\$bun\\bun.cmd'; $t='@\"%~dp0\\bin\\bun.exe\" %*'; $shimDir=(Split-Path -Parent $shim).TrimEnd('\\','/')+'\\'; $e=[Regex]::Replace($t,'%~dp0[\\\\/]?',{$shimDir},'IgnoreCase'); if ($e -match '([A-Za-z]:[\\\\/][^\"''\\r\\n]+?[\\\\/]bun\\.exe)') { Write-Output $Matches[1] }",
    ]);
    expect(new TextDecoder().decode(dp0Check.stdout).trim()).toBe("C:\\tools\\$bun\\bin\\bun.exe");

    // First-launch nested non-existent --data_dir must succeed cleanly without PATH_OUTSIDE_ROOT
    const nestedNewDataDir = path.join(fx.base, "brand-new", "deep", "plugin-data");
    const nestedTransport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_BUNDLE, `--data_dir=${nestedNewDataDir}`, `--brain_dir=${fx.brainDir}`],
      env: { ...process.env, DO_NOT_TRACK: "1" } as Record<string, string>,
    });
    const nestedClient = new Client({ name: "gobp-firstlaunch-client", version: "0.1.0" });
    try {
      await nestedClient.connect(nestedTransport);
      const r = await nestedClient.callTool({
        name: "app_upsert_backlog_item",
        arguments: { title: "First launch", body: "Nested data dir created cleanly" },
      });
      expect(r.isError).toBeFalsy();
      expect(fs.existsSync(path.join(nestedNewDataDir, "backlog.json"))).toBe(true);
    } finally {
      await nestedClient.close();
    }
  }, 30_000);

  test("rejects intra-plugin symlink pointing from .html to .json and caps 180 long-role subagents safely", async () => {
    const fx = makeTempFixture();
    const symPath = path.join(REPO_ROOT, ".tmp-gobp-sym-test.html");
    let createdSymlink = false;
    try {
      try {
        fs.symlinkSync(path.join(REPO_ROOT, "package.json"), symPath, "file");
        createdSymlink = true;
      } catch {
        // Unprivileged Windows environments may forbid file symlinks
      }
      if (createdSymlink) {
        const t = new StdioClientTransport({
          command: process.execPath,
          args: [SERVER_BUNDLE, `--data_dir=${fx.dataDir}`, `--brain_dir=${fx.brainDir}`],
          env: { ...process.env, DO_NOT_TRACK: "1", GOBP_APP_HTML: symPath } as Record<string, string>,
        });
        const c = new Client({ name: "gobp-sym-client", version: "0.1.0" });
        try {
          await c.connect(t);
          let errMsg = "";
          try {
            await c.readResource({ uri: "ui://orchestrator-backlog/app.html" });
          } catch (err) {
            errMsg = err instanceof Error ? err.message : String(err);
          }
          expect(errMsg).toMatch(/\.html or \.htm/i);
        } finally {
          await c.close();
        }
      }
    } finally {
      if (createdSymlink) {
        try {
          fs.unlinkSync(symPath);
        } catch {
          // ignore
        }
      }
    }

    // 180 subagents with 4.5 KiB role strings must stay well under 900 KiB
    const lines: string[] = [];
    const longRole = "R".repeat(4600);
    for (let i = 1; i <= 180; i++) {
      const cid = `60000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      lines.push(
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-19T12:00:00Z",
          tool_calls: [{ name: "invoke_subagent", args: { TypeName: '"qa-reviewer"', Role: JSON.stringify(longRole) } }],
        }),
        JSON.stringify({
          type: "GENERIC",
          created_at: "2026-12-19T12:00:01Z",
          content: `Created the following subagent: {"conversationId":"${cid}","workspaceUris":[]}`,
        }),
      );
    }
    fs.writeFileSync(
      path.join(fx.brainDir, ROOT_ID, ".system_generated", "logs", "transcript.jsonl"),
      lines.join("\n") + "\n",
      "utf8",
    );
    const t2 = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_BUNDLE, `--data_dir=${fx.dataDir}`, `--brain_dir=${fx.brainDir}`],
      env: { ...process.env, DO_NOT_TRACK: "1" } as Record<string, string>,
    });
    const c2 = new Client({ name: "gobp-180-client", version: "0.1.0" });
    try {
      await c2.connect(t2);
      const res = await c2.callTool({ name: "open_orchestrator_panel", arguments: {} });
      expect(res.isError).toBeFalsy();
      const sc = res.structuredContent as { tree: { root: { children: Array<{ role: string }> } } | null };
      const bytes = Buffer.byteLength(JSON.stringify(sc), "utf8");
      expect(bytes).toBeLessThanOrEqual(900 * 1024);
      if (sc.tree) {
        expect(sc.tree.root.children[0]!.role.length).toBeLessThanOrEqual(240);
      }
    } finally {
      await c2.close();
    }
  }, 15_000);
  test("native Plugins entrypoints: four aux_pane view tools + one global sidebar entry with view routing and strict input validation", async () => {
    const fx = makeTempFixture();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_BUNDLE, `--data_dir=${fx.dataDir}`, `--brain_dir=${fx.brainDir}`],
      env: { ...process.env, DO_NOT_TRACK: "1" } as Record<string, string>,
    });
    const client = new Client({ name: "gobp-entrypoints-client", version: "0.1.0" });

    type EntrypointTool = {
      name: string;
      title?: string;
      annotations?: { readOnlyHint?: boolean };
      inputSchema?: { properties?: Record<string, unknown>; required?: string[] };
      _meta?: {
        ui?: { resourceUri?: string; visibility?: string[] };
        "com.google.antigravity/ui"?: { entrypoints?: Array<{ type: string; title?: string; hideFloatingComposer?: boolean }> };
      };
    };
    type PanelSc = {
      view: string;
      defaultTab: string;
      focusScopeId?: string;
      activeSessionId: string | null;
      tree: { stats: { nodeCount: number } } | null;
      backlogCount: number;
      backlogItems: unknown[];
    };

    async function expectRejected(name: string, args: Record<string, unknown>): Promise<void> {
      let rejected = false;
      try {
        const res = await client.callTool({ name, arguments: args });
        rejected = res.isError === true;
      } catch {
        rejected = true;
      }
      expect(rejected).toBe(true);
    }

    const EXPECTED = [
      { name: "open_agents_panel", title: "Agents", view: "agents", defaultTab: "orchestrators" },
      { name: "open_backlog_panel", title: "Backlog", view: "backlog", defaultTab: "backlog" },
      { name: "open_review_policy_panel", title: "Review Policy", view: "review-policy", defaultTab: "review-policy" },
      { name: "open_stalled_agents_panel", title: "Stalled Agents", view: "stalled", defaultTab: "stalled" },
      { name: "open_threads_panel", title: "Threads", view: "threads", defaultTab: "threads" },
    ] as const;

    try {
      await client.connect(transport);
      const toolList = await client.listTools();
      const byName = new Map(toolList.tools.map((t) => [t.name, t as unknown as EntrypointTool]));

      // Exactly one global sidebar entry and exactly five aux_pane entries across the whole server
      const allEntrypoints = toolList.tools.flatMap((t) =>
        ((t as unknown as EntrypointTool)._meta?.["com.google.antigravity/ui"]?.entrypoints ?? []).map((e) => ({ tool: t.name, ...e })),
      );
      expect(allEntrypoints.filter((e) => e.type === "global").map((e) => e.tool)).toEqual(["open_orchestrator_panel"]);
      expect(allEntrypoints.filter((e) => e.type === "aux_pane").map((e) => e.tool).sort()).toEqual(
        EXPECTED.map((e) => e.name).slice().sort(),
      );

      for (const exp of EXPECTED) {
        const tool = byName.get(exp.name);
        expect(tool).toBeDefined();
        expect(tool!.title).toBe(exp.title);
        expect(tool!.annotations?.readOnlyHint).toBe(true);
        expect(tool!._meta?.ui?.resourceUri).toBe("ui://orchestrator-backlog/app.html");
        expect(tool!._meta?.ui?.visibility).toEqual(["model", "app"]);
        expect(tool!._meta?.["com.google.antigravity/ui"]?.entrypoints).toEqual([
          { type: "aux_pane", title: exp.title, hideFloatingComposer: true },
        ]);
        // Host launches entrypoints with `{}`: every argument must be optional
        expect(tool!.inputSchema?.required ?? []).toEqual([]);
        const props = Object.keys(tool!.inputSchema?.properties ?? {}).sort();
        expect(props).toEqual(exp.name === "open_review_policy_panel" ? ["scopeId", "sessionId"] : ["sessionId"]);

        // `{}` launch returns the shared panel payload plus the routed view
        const res = await client.callTool({ name: exp.name, arguments: {} });
        expect(res.isError).toBeFalsy();
        const sc = res.structuredContent as PanelSc;
        expect(sc.view).toBe(exp.view);
        expect(sc.defaultTab).toBe(exp.defaultTab);
        expect(sc.focusScopeId).toBeUndefined();
        expect(sc.activeSessionId).toBe(ROOT_ID);
        expect(sc.tree?.stats.nodeCount).toBe(2);
        expect(sc.backlogCount).toBe(0);
        expect(Array.isArray(sc.backlogItems)).toBe(true);
        const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
        expect(text).toContain(`Opened ${exp.title} panel (view=${exp.view})`);

        // Explicit valid sessionId is honored
        const explicit = await client.callTool({ name: exp.name, arguments: { sessionId: ROOT_ID } });
        expect(explicit.isError).toBeFalsy();
        expect((explicit.structuredContent as PanelSc).activeSessionId).toBe(ROOT_ID);

        // Invalid sessionId rejected (never silently falls back to another session)
        await expectRejected(exp.name, { sessionId: "not-a-uuid" });
        await expectRejected(exp.name, { sessionId: "../../etc/passwd" });
      }

      // Review Policy: scopeId echoed as focusScopeId; invalid scopeId rejected
      const focused = await client.callTool({
        name: "open_review_policy_panel",
        arguments: { sessionId: ROOT_ID, scopeId: CHILD_ID },
      });
      expect(focused.isError).toBeFalsy();
      const focusedSc = focused.structuredContent as PanelSc;
      expect(focusedSc.view).toBe("review-policy");
      expect(focusedSc.focusScopeId).toBe(CHILD_ID);
      await expectRejected("open_review_policy_panel", { scopeId: "not-a-uuid" });
      await expectRejected("open_review_policy_panel", { scopeId: "" });
      await expectRejected("open_review_policy_panel", { scopeId: `${CHILD_ID}\u0000` });

      // Global entry: `{}` defaults to agents view with legacy defaultTab, and widened defaultTab enum routes views
      const openTool = byName.get("open_orchestrator_panel")!;
      expect(openTool._meta?.["com.google.antigravity/ui"]?.entrypoints).toEqual([
        { type: "global", title: "Orchestrators & Backlog" },
      ]);
      const globalDefault = await client.callTool({ name: "open_orchestrator_panel", arguments: {} });
      expect(globalDefault.isError).toBeFalsy();
      expect((globalDefault.structuredContent as PanelSc).view).toBe("agents");
      expect((globalDefault.structuredContent as PanelSc).defaultTab).toBe("orchestrators");

      for (const [tab, view] of [
        ["orchestrators", "agents"],
        ["agents", "agents"],
        ["threads", "threads"],
        ["backlog", "backlog"],
        ["review-policy", "review-policy"],
        ["stalled", "stalled"],
      ] as const) {
        const res = await client.callTool({ name: "open_orchestrator_panel", arguments: { defaultTab: tab } });
        expect(res.isError).toBeFalsy();
        const sc = res.structuredContent as PanelSc;
        expect(sc.defaultTab).toBe(tab);
        expect(sc.view).toBe(view);
        expect(sc.focusScopeId).toBeUndefined();
      }
      await expectRejected("open_orchestrator_panel", { defaultTab: "settings" });
      await expectRejected("open_orchestrator_panel", { sessionId: "not-a-uuid" });
    } finally {
      await client.close();
    }
  }, 30_000);

  test("lists all entrypoint, model+app, and app-only tools with resource metadata and handles fresh-install empty state cleanly", async () => {
    const fx = makeTempFixture();
    const emptyBrain = path.join(fx.base, "empty-brain");
    fs.mkdirSync(emptyBrain, { recursive: true });
    const emptyData = path.join(fx.base, "empty-data");

    type ToolMeta = {
      name: string;
      _meta?: {
        ui?: { resourceUri?: string; visibility?: string[] };
        "com.google.antigravity/ui"?: { entrypoints?: Array<{ type: string; title?: string }> };
      };
    };
    type PanelSc = {
      view: string;
      defaultTab: string;
      focusScopeId?: string;
      sessions?: unknown[];
      activeSessionId: string | null;
      tree: unknown;
      backlogCount: number;
      backlogItems: unknown[];
    };

    const ENTRYPOINT_TOOLS = [
      "open_orchestrator_panel",
      "open_agents_panel",
      "open_backlog_panel",
      "open_review_policy_panel",
      "open_stalled_agents_panel",
      "open_threads_panel",
    ];
    const MODEL_APP_TOOLS = [
      "app_resolve_recipient",
      "app_detect_stalls",
      "app_build_stall_recovery_plan",
      "app_get_review_settings",
      "app_list_threads",
      "app_get_thread",
      "app_create_thread",
      "app_update_thread",
      "app_delete_thread",
      "app_reorder_threads",
      "app_add_thread_member",
      "app_remove_thread_member",
      "app_reconcile_threads",
    ];
    const APP_ONLY_TOOLS = [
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

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_BUNDLE, `--data_dir=${fx.dataDir}`, `--brain_dir=${fx.brainDir}`],
      env: { ...process.env, DO_NOT_TRACK: "1" } as Record<string, string>,
    });
    const client = new Client({ name: "gobp-catalog-client", version: "0.1.0" });
    try {
      await client.connect(transport);

      // Resource catalog exposes the strict-CSP UI resource metadata
      const resources = await client.listResources();
      const uiRes = resources.resources.find((r) => r.uri === "ui://orchestrator-backlog/app.html") as
        | { mimeType?: string; _meta?: { ui?: { prefersBorder?: boolean; csp?: Record<string, unknown[]> } } }
        | undefined;
      expect(uiRes).toBeDefined();
      expect(uiRes!.mimeType).toBe("text/html;profile=mcp-app");
      expect(uiRes!._meta?.ui?.prefersBorder).toBe(false);
      expect(uiRes!._meta?.ui?.csp).toEqual({
        connectDomains: [],
        resourceDomains: [],
        frameDomains: [],
        baseUriDomains: [],
      });

      // Tool catalog contains every entrypoint, model+app tool, and app-only tool with expected visibility
      const toolList = await client.listTools();
      const byName = new Map(toolList.tools.map((t) => [t.name, t as unknown as ToolMeta]));
      expect(toolList.tools.length).toBe(ENTRYPOINT_TOOLS.length + MODEL_APP_TOOLS.length + APP_ONLY_TOOLS.length);
      expect(Array.from(byName.keys()).sort()).toEqual([...ENTRYPOINT_TOOLS, ...MODEL_APP_TOOLS, ...APP_ONLY_TOOLS].sort());

      for (const name of ENTRYPOINT_TOOLS) {
        const tool = byName.get(name)!;
        expect(tool._meta?.ui?.resourceUri).toBe("ui://orchestrator-backlog/app.html");
        expect(tool._meta?.ui?.visibility).toEqual(["model", "app"]);
        expect(tool._meta?.["com.google.antigravity/ui"]?.entrypoints?.length).toBe(1);
      }
      for (const name of MODEL_APP_TOOLS) {
        const tool = byName.get(name)!;
        expect(tool._meta?.ui?.visibility).toEqual(["model", "app"]);
        expect(tool._meta?.ui?.resourceUri).toBeUndefined();
        expect(tool._meta?.["com.google.antigravity/ui"]?.entrypoints).toBeUndefined();
      }
      for (const name of APP_ONLY_TOOLS) {
        const tool = byName.get(name)!;
        expect(tool._meta?.ui?.visibility).toEqual(["app"]);
        expect(tool._meta?.ui?.resourceUri).toBeUndefined();
        expect(tool._meta?.["com.google.antigravity/ui"]?.entrypoints).toBeUndefined();
      }

      // Review Policy scopeId without an explicit sessionId uses the latest session and echoes focusScopeId
      const focused = await client.callTool({ name: "open_review_policy_panel", arguments: { scopeId: CHILD_ID } });
      expect(focused.isError).toBeFalsy();
      const focusedSc = focused.structuredContent as PanelSc;
      expect(focusedSc.view).toBe("review-policy");
      expect(focusedSc.defaultTab).toBe("review-policy");
      expect(focusedSc.activeSessionId).toBe(ROOT_ID);
      expect(focusedSc.focusScopeId).toBe(CHILD_ID);
      const focusedText = (focused.content as Array<{ type: string; text: string }>)[0]!.text;
      expect(focusedText).toContain(`focus scope ${CHILD_ID.slice(0, 8)}`);

      // Non-policy entrypoints never echo focusScopeId even if scopeId is passed
      const agentsIgnoringScope = await client.callTool({
        name: "open_agents_panel",
        arguments: { scopeId: CHILD_ID },
      });
      expect(agentsIgnoringScope.isError).toBeFalsy();
      expect((agentsIgnoringScope.structuredContent as PanelSc).focusScopeId).toBeUndefined();

      // Error path: valid UUID node missing from the session returns a clean isError result
      const missingProof = await client.callTool({
        name: "app_get_agent_proof",
        arguments: { sessionId: ROOT_ID, conversationId: "30000000-0000-4000-8000-000000000099" },
      });
      expect(missingProof.isError).toBe(true);
      expect((missingProof.content as Array<{ type: string; text: string }>)[0]!.text).toContain("not found");

      // Error path: deleting a non-existent policy override is a clean no-op result
      const delMissing = await client.callTool({
        name: "app_delete_review_settings",
        arguments: { scopeType: "session", scopeId: ROOT_ID },
      });
      expect(delMissing.isError).toBeFalsy();
      expect((delMissing.structuredContent as { deleted: boolean }).deleted).toBe(false);

      // Error path: missing required app-only argument is rejected
      let rejectedMissingArg = false;
      try {
        const res = await client.callTool({ name: "app_get_agent_proof", arguments: { sessionId: ROOT_ID } });
        rejectedMissingArg = res.isError === true;
      } catch {
        rejectedMissingArg = true;
      }
      expect(rejectedMissingArg).toBe(true);
    } finally {
      await client.close();
    }

    // Fresh install (no local session transcripts): every entrypoint accepts `{}` and returns empty defaults
    const emptyTransport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_BUNDLE, `--data_dir=${emptyData}`, `--brain_dir=${emptyBrain}`],
      env: { ...process.env, DO_NOT_TRACK: "1" } as Record<string, string>,
    });
    const emptyClient = new Client({ name: "gobp-empty-client", version: "0.1.0" });
    try {
      await emptyClient.connect(emptyTransport);
      const EXPECTED_EMPTY = [
        { name: "open_orchestrator_panel", title: "Orchestrators & Backlog", view: "agents", defaultTab: "orchestrators" },
        { name: "open_agents_panel", title: "Agents", view: "agents", defaultTab: "orchestrators" },
        { name: "open_backlog_panel", title: "Backlog", view: "backlog", defaultTab: "backlog" },
        { name: "open_review_policy_panel", title: "Review Policy", view: "review-policy", defaultTab: "review-policy" },
        { name: "open_stalled_agents_panel", title: "Stalled Agents", view: "stalled", defaultTab: "stalled" },
        { name: "open_threads_panel", title: "Threads", view: "threads", defaultTab: "threads" },
      ];
      for (const exp of EXPECTED_EMPTY) {
        const res = await emptyClient.callTool({ name: exp.name, arguments: {} });
        expect(res.isError).toBeFalsy();
        const sc = res.structuredContent as PanelSc;
        expect(sc.view).toBe(exp.view);
        expect(sc.defaultTab).toBe(exp.defaultTab);
        expect(sc.sessions).toEqual([]);
        expect(sc.activeSessionId).toBeNull();
        expect(sc.tree).toBeNull();
        expect(sc.backlogCount).toBe(0);
        expect(sc.backlogItems).toEqual([]);
        expect(sc.focusScopeId).toBeUndefined();
        const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
        expect(text).toContain(`Opened ${exp.title} panel (view=${exp.view}; no local session transcripts found; 0 backlog items`);
      }

      // Session-scoped tools return clean error results rather than crashing when no sessions exist
      for (const [name, args] of [
        ["app_detect_stalls", {}],
        ["app_build_stall_recovery_plan", {}],
        ["app_resolve_recipient", { input: "[Anyone] hello" }],
      ] as const) {
        const res = await emptyClient.callTool({ name, arguments: { ...args } });
        expect(res.isError).toBe(true);
        expect((res.content as Array<{ type: string; text: string }>)[0]!.text).toMatch(
          /No local session transcripts available/i,
        );
      }

      // Policy settings remain readable on a fresh install using built-in defaults/presets only
      const rev = await emptyClient.callTool({ name: "app_get_review_settings", arguments: {} });
      expect(rev.isError).toBeFalsy();
      const revSc = rev.structuredContent as {
        sessionId: string | null;
        effectiveByScopeId: Record<string, unknown>;
        presets: Record<string, unknown>;
      };
      expect(revSc.sessionId).toBeNull();
      expect(revSc.effectiveByScopeId).toEqual({});
      expect(Object.keys(revSc.presets).sort()).toEqual(["fast-3-pass"]);
    } finally {
      await emptyClient.close();
    }
  }, 30_000);
});
