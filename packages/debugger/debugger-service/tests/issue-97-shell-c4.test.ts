import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

const SERVICE_DIR = resolve(import.meta.dir, "..");
const PUBLIC_DIR = join(SERVICE_DIR, "public");
const HOLLOW_JS = readFileSync(join(PUBLIC_DIR, "hollow-shell.js"), "utf8").replace(/\r\n/g, "\n");
const BOOTSTRAP_JS = readFileSync(join(PUBLIC_DIR, "bootstrap.js"), "utf8").replace(/\r\n/g, "\n");
const SERVER_TS = readFileSync(join(SERVICE_DIR, "server.ts"), "utf8").replace(/\r\n/g, "\n");

function postAuthed(running: RunningDebuggerServer, path: string, body: unknown) {
  return fetch(running.url + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
    body: JSON.stringify(body),
  });
}

async function openSse(running: RunningDebuggerServer): Promise<{
  reader: ReadableStreamDefaultReader<Uint8Array>;
  abort: AbortController;
}> {
  const ticketRes = await fetch(`${running.url}/api/ui/watch/ticket`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: running.url },
    body: "{}",
  });
  expect(ticketRes.status).toBe(200);
  const { ticket } = (await ticketRes.json()) as { ticket: string };
  const abort = new AbortController();
  const res = await fetch(`${running.url}/api/ui/watch?ticket=${encodeURIComponent(ticket)}`, {
    signal: abort.signal,
  });
  expect(res.status).toBe(200);
  return { reader: res.body!.getReader(), abort };
}

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  needle: string,
  timeoutMs: number,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (!text.includes(needle)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const read = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
    ]);
    if (!read || read.done) break;
    text += decoder.decode(read.value, { stream: true });
  }
  return text;
}

describe("Issue #97 C4 read-only navigation, shell contract, and in-process GOBP bridge", () => {
  test("POST /api/c4/navigate is read-only: 10 calls cause 0 causalCutSeq bumps and 0 SSE state-sync broadcasts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "i97-c4-ro-"));
    const running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(SERVICE_DIR, ".."),
      dbPath: join(dir, "debugger.sqlite"),
      gobpDataDir: join(dir, "gobp"),
    });
    try {
      const compiled = (await postAuthed(running, "/api/automaton/compile", {
        name: "harness-session:claude-code-tui:proj-alpha/sess-1:sub:qa-rev",
        naturalLanguage: "Start at INIT. INIT -> REVIEW on ready. REVIEW -> DONE on pass. Accept at DONE.",
      }).then((r) => r.json())) as any;
      expect(compiled.ok).toBe(true);
      const automatonId = compiled.automaton.automatonId as string;
      const stateId = compiled.automaton.states[0].id as string;

      const before = (await fetch(`${running.url}/api/automaton/list`).then((r) => r.json())) as any;
      const baselineSeq = Number(before.causalCutSeq);

      const { reader, abort } = await openSse(running);
      try {
        const hello = await readSseUntil(reader, "event: hello", 2000);
        expect(hello).toContain("event: hello");

        const hops = [
          { nodeId: "c4:root", direction: "down", childId: "c4:context:claude" },
          { nodeId: "c4:context:claude", direction: "down", childId: "c4:harness:claude-code-tui" },
          { nodeId: "c4:harness:claude-code-tui", direction: "down", childId: "c4:thread:claude-code-tui:proj-alpha" },
          { nodeId: "c4:thread:claude-code-tui:proj-alpha", direction: "down", childId: "c4:session:claude-code-tui:proj-alpha:sess-1" },
          { nodeId: "c4:session:claude-code-tui:proj-alpha:sess-1", direction: "down", childId: "c4:subagent:claude-code-tui:proj-alpha:sess-1:sub:qa-rev" },
          { nodeId: "c4:subagent:claude-code-tui:proj-alpha:sess-1:sub:qa-rev", direction: "down", childId: `c4:automaton:${automatonId}` },
          { nodeId: `c4:automaton:${automatonId}`, direction: "down", childId: `c4:state:${automatonId}:${stateId}` },
        ];
        for (let round = 0; round < 10; round++) {
          const hop = hops[round % hops.length]!;
          const res = await postAuthed(running, "/api/c4/navigate", { ...hop, mode: "full" });
          expect(res.status, `navigate round ${round}`).toBe(200);
          expect(res.headers.get("x-causal-cut-seq")).toBe(String(baselineSeq));
          const body = (await res.json()) as any;
          expect(body.ok).toBe(true);
          expect(body.causalCutSeq).toBe(baselineSeq);
          expect(typeof body.moved, `moved boolean round ${round}`).toBe("boolean");
          expect(body.moved, `navigate hop round ${round}: ${hop.nodeId} -> ${hop.childId}`).toBe(true);
          expect(Array.isArray(body.children), `children array round ${round}`).toBe(true);
        }

        const opencodeDispatch = await postAuthed(running, "/api/reverse/dispatch", {
          verb: "c4.navigate",
          origin: "opencode",
          args: { nodeId: "c4:context:opencode", direction: "down", mode: "full" },
        });
        expect(opencodeDispatch.status).toBe(200);
        expect(opencodeDispatch.headers.get("x-causal-cut-seq")).toBe(String(baselineSeq));
        const dispatchBody = (await opencodeDispatch.json()) as any;
        expect(dispatchBody.ok).toBe(true);
        expect(dispatchBody.origin).toBe("opencode");
        expect(dispatchBody.causalCutSeq).toBe(baselineSeq);
        expect(typeof dispatchBody.moved).toBe("boolean");
        expect(dispatchBody.moved).toBe(true);

        // Causal sentinel mutation fence: issue a write and wait for its own state-sync event.
        // Any stray broadcast from the preceding read-only C4 navigations would arrive before the sentinel.
        const sentinelRes = await postAuthed(running, "/api/automaton/step", { automatonId, event: "ready" });
        expect(sentinelRes.status).toBe(200);
        const sentinelBody = (await sentinelRes.json()) as any;
        expect(sentinelBody.ok).toBe(true);
        const streamText = await readSseUntil(reader, "event: state-sync", 3000);
        const sentinelIdx = streamText.indexOf("event: state-sync");
        expect(sentinelIdx).toBeGreaterThanOrEqual(0);
        const preSentinel = streamText.slice(0, sentinelIdx);
        expect(preSentinel).not.toContain("event: state-sync");
        expect(preSentinel).not.toContain("c4.navigate");
        expect(streamText.slice(sentinelIdx)).toContain('"verb":"step"');
      } finally {
        abort.abort();
        try {
          await reader.cancel();
        } catch {}
      }

      const after = (await fetch(`${running.url}/api/automaton/list`).then((r) => r.json())) as any;
      // Only the explicit causal sentinel step may bump the sequence; the 10 navigations must not.
      expect(Number(after.causalCutSeq)).toBe(baselineSeq + 1);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25000);

  test("hollow-shell.js uses one ?mode=full tree fetch, one navigate request per drill step with returned children, URL ?c4 sync, and correct fallback levels", () => {
    const treeFetches = HOLLOW_JS.match(/\/api\/c4\/tree\?mode=full/g) || [];
    expect(treeFetches.length).toBe(1);
    expect(HOLLOW_JS).toContain('fetch("/api/c4/tree?mode=full")');
    expect(HOLLOW_JS).not.toContain("/api/c4/tree?nodeId=");
    expect(HOLLOW_JS).not.toContain("mode=full&nodeId");
    expect(HOLLOW_JS).not.toContain("treeJson");
    expect(HOLLOW_JS).toContain('mode: "full"');
    expect(HOLLOW_JS).toContain('direction: "down"');
    expect(HOLLOW_JS).toContain("data.children");
    expect(HOLLOW_JS).toContain("history.replaceState");
    expect(HOLLOW_JS).toContain("URLSearchParams(window.location.search).get(\"c4\")");
    expect(HOLLOW_JS).toContain("searchParams.set(\"c4\"");
    expect(HOLLOW_JS).toContain("searchParams.delete(\"c4\")");

    const start = HOLLOW_JS.indexOf("function fallbackC4Tree()");
    const end = HOLLOW_JS.indexOf("function readC4NodeIdFromUrl", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const fnSource = HOLLOW_JS.slice(start, end);
    const fallbackState = {
      threads: [
        {
          id: "thread-1",
          name: "thread-one",
          linkedProjects: ["pkg/a"],
          sessions: [
            {
              id: "ses-1",
              title: "Session One",
              harness: "opencode",
              subagents: [{ id: "sub-1", role: "worker", depth: 1, status: "running" }],
            },
          ],
        },
      ],
    };
    const tree = new Function(
      "state",
      "activeThread",
      "harnessLabel",
      `${fnSource}\nreturn fallbackC4Tree();`,
    )(
      fallbackState,
      () => fallbackState.threads[0],
      (h: string) => h,
    ) as any;

    const byId = new Map<string, any>();
    const walk = (node: any) => {
      byId.set(node.id, node);
      for (const ch of node.children || []) walk(ch);
    };
    walk(tree);

    expect(tree.level).toBe("context");
    expect(byId.get("c4:context:moore")?.level).toBe("harness");
    expect(byId.get("c4:thread:thread-1")?.level).toBe("thread");
    expect(byId.get("c4:session:ses-1")?.level).toBe("session");
    expect(byId.get("c4:subagent:sub-1")?.level).toBe("subagent");
    expect(byId.get("c4:automaton:sub-1")?.level).toBe("automaton");
    expect(byId.get("c4:state:sub-1:active")?.level).toBe("state");
  });

  test("single canonical shell contract: ?panels=1|2 + data-shell=hollow + ?legacy=1 with zero shell.html or /api/panel-config bloat", async () => {
    expect(BOOTSTRAP_JS).toContain('setAttribute("data-shell", "hollow")');
    expect(BOOTSTRAP_JS).toContain('qs.get("panels")');
    expect(BOOTSTRAP_JS).toContain('qPanels === "1" ? "1" : "2"');
    expect(BOOTSTRAP_JS).toContain('qs.get("legacy") !== "1"');
    expect(BOOTSTRAP_JS).toContain('setAttribute("data-panels"');
    expect(BOOTSTRAP_JS).not.toContain("data-shell\", \"hollow-opencode");
    expect(JSON.stringify(HOLLOW_JS)).not.toContain("hollow-opencode");

    expect(existsSync(join(PUBLIC_DIR, "shell.html"))).toBe(false);
    expect(SERVER_TS).not.toContain("/api/panel-config");
    expect(SERVER_TS).not.toContain("GOBP_EMBED_PARENT_ORIGINS");
    expect(SERVER_TS).not.toContain("ui_threads");

    const dir = mkdtempSync(join(tmpdir(), "i97-shell-"));
    const running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(SERVICE_DIR, ".."),
      dbPath: join(dir, "debugger.sqlite"),
      gobpDataDir: join(dir, "gobp"),
    });
    try {
      const indexRes = await fetch(`${running.url}/?panels=1`);
      expect(indexRes.status).toBe(200);
      const html = await indexRes.text();
      expect(html).toContain("/assets/hollow-shell.css");
      expect(html).toContain("/assets/hollow-shell.js");
      expect(html).not.toContain("/api/panel-config");
      const bootstrapRes = await fetch(`${running.url}/assets/bootstrap.js`);
      expect(bootstrapRes.status).toBe(200);
      const panelConfig = await fetch(`${running.url}/api/panel-config`);
      expect(panelConfig.status).toBe(404);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("POST /api/gobp/tool runs in-process via createGobpServer().callTool() behind loopback + Bearer auth with no panel.json hop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "i97-gobp-tool-"));
    const gobpDataDir = join(dir, "gobp");
    const running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(SERVICE_DIR, ".."),
      dbPath: join(dir, "debugger.sqlite"),
      gobpDataDir,
    });
    try {
      const unauthorized = await fetch(`${running.url}/api/gobp/tool`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: running.url },
        body: JSON.stringify({ name: "app_list_backlog", args: {} }),
      });
      expect(unauthorized.status).toBe(401);

      const upsertRes = await postAuthed(running, "/api/gobp/tool", {
        name: "app_upsert_backlog_item",
        args: { title: "Issue #97 in-process bridge", body: "Runs via createGobpServer().callTool()", kind: "note" },
      });
      const upsertText = await upsertRes.text();
      expect(upsertRes.status, upsertText).toBe(200);
      const upsertBody = JSON.parse(upsertText) as any;
      expect(upsertBody.ok).toBe(true);
      expect(upsertBody.tool).toBe("app_upsert_backlog_item");
      expect(upsertBody.structuredContent?.item?.title).toBe("Issue #97 in-process bridge");

      const listRes = await postAuthed(running, "/api/gobp/tool", {
        name: "app_list_backlog",
        args: {},
      });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as any;
      expect(listBody.ok).toBe(true);
      expect(listBody.structuredContent?.totalCount).toBe(1);
      expect(listBody.structuredContent?.items?.[0]?.title).toBe("Issue #97 in-process bridge");

      expect(existsSync(join(gobpDataDir, "backlog.json"))).toBe(true);
      expect(existsSync(join(gobpDataDir, "panel.json"))).toBe(false);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25000);
});
