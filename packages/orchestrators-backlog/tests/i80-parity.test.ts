import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPanelServer, type PanelServerHandle } from "../src/panel-server.ts";
import { SESSION_ID_REGEX_SOURCE } from "../src/security.ts";
import { createGobpServer } from "../src/server.ts";
import { resolvePanelRoute, tabForView } from "../ui/panel-view-routing.ts";
import { resolveStandaloneInitialCall } from "../ui/host-bridge-standalone.ts";

const tempDirs: string[] = [];
const handles: PanelServerHandle[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-i80-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (handles.length > 0) {
    const handle = handles.pop()!;
    try {
      await handle.close();
    } catch {}
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("issue #80 OBP schema and dual-mode parity", () => {
  test("SESSION_ID_REGEX_SOURCE accepts uppercase UUIDs and preserves ses_ base62 casing", () => {
    const re = new RegExp(`^${SESSION_ID_REGEX_SOURCE}$`);
    const upperUuid = "20000000-0000-4000-8000-000000000ABC";
    const ses = "ses_d70436f28ffeQDlhxv81Fbyfmo";
    expect(re.test(upperUuid)).toBe(true);
    expect(re.test(upperUuid.toLowerCase())).toBe(true);
    expect(re.test(ses)).toBe(true);
    expect(re.test("ses_d70436f28ffeQDlhxv81Fbyfmo").valueOf()).toBe(true);
    expect(re.test("../etc/passwd")).toBe(false);
    expect(re.test("not-a-session")).toBe(false);
  });

  test("panel view routing exposes threads and preserves ses_ casing while normalizing UUIDs", () => {
    expect(resolvePanelRoute({ view: "threads" })).toEqual({ view: "threads" });
    expect(resolvePanelRoute({ defaultTab: "threads" })).toEqual({ view: "threads" });
    expect(tabForView("threads")).toBe("orchestrators");
    const upperUuid = "20000000-0000-4000-8000-000000000ABC";
    expect(resolvePanelRoute({ view: "review-policy", focusScopeId: upperUuid })).toEqual({
      view: "review-policy",
      focusScopeId: upperUuid.toLowerCase(),
    });
    const ses = "ses_d70436f28ffeQDlhxv81Fbyfmo";
    expect(resolvePanelRoute({ view: "review-policy", focusScopeId: ses })).toEqual({
      view: "review-policy",
      focusScopeId: ses,
    });
  });

  test("standalone host bridge maps ?view= and ?scopeId= to open_*_panel entrypoints", () => {
    expect(resolveStandaloneInitialCall("")).toEqual({ name: "open_orchestrator_panel", args: {} });
    expect(resolveStandaloneInitialCall("?view=backlog&sessionId=abc")).toEqual({
      name: "open_backlog_panel",
      args: { sessionId: "abc" },
    });
    expect(resolveStandaloneInitialCall("?view=threads")).toEqual({
      name: "open_threads_panel",
      args: {},
    });
    expect(resolveStandaloneInitialCall("?view=review-policy&scopeId=CHILD")).toEqual({
      name: "open_review_policy_panel",
      args: { scopeId: "CHILD" },
    });
    expect(resolveStandaloneInitialCall("?scopeId=CHILD")).toEqual({
      name: "open_review_policy_panel",
      args: { scopeId: "CHILD" },
    });
    expect(resolveStandaloneInitialCall("?view=orchestrators")).toEqual({
      name: "open_agents_panel",
      args: {},
    });
  });

  test("Thread MCP tools work through the shared callTool registry with linked_projects and Session=Orchestrator invariants", async () => {
    const base = makeTempDir();
    const dataDir = path.join(base, "data");
    const brainDir = path.join(base, "brain");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(brainDir, { recursive: true });
    const liveUuid = "20000000-0000-4000-8000-000000000002";
    const missingUuid = "99999999-0000-4000-8000-000000000009";
    const ses = "ses_d70436f28ffeQDlhxv81Fbyfmo";
    fs.mkdirSync(path.join(brainDir, liveUuid), { recursive: true });

    const created = createGobpServer({ dataDir, brainRoot: brainDir });
    const call = created.callTool;

    const open = (await call("open_threads_panel", {})) as any;
    expect(open.isError).not.toBe(true);
    expect(open.structuredContent.view).toBe("threads");
    expect(open.structuredContent.defaultTab).toBe("threads");
    expect(Array.isArray(open.structuredContent.threads)).toBe(true);

    const createRes = (await call("app_create_thread", {
      title: "Thread Alpha",
      linkedProjects: ["packages/core-model", "PACKAGES/CORE-MODEL", "tests/"],
      harnessKind: "Codex",
      memberSessionIds: [liveUuid, ses],
    })) as any;
    expect(createRes.isError).not.toBe(true);
    const thread = createRes.structuredContent.thread;
    expect(thread.title).toBe("Thread Alpha");
    expect(thread.linkedProjects).toEqual(["packages/core-model", "tests/"]);
    expect(thread.harnessKind).toBe("Codex");
    expect(thread.members).toHaveLength(2);
    for (const member of thread.members) {
      expect(member.depth).toBe(0);
      expect(member.isOrchestrator).toBe(true);
      expect(member.harnessKind).toBe("Codex");
    }
    expect(thread.members.some((m: any) => m.sessionId === ses)).toBe(true);
    expect(thread.sessions).toEqual(thread.members);

    const getRes = (await call("app_get_thread", { id: thread.id })) as any;
    expect(getRes.structuredContent.thread.id).toBe(thread.id);

    const updateRes = (await call("app_update_thread", {
      id: thread.id,
      name: "Thread Alpha Renamed",
      linkedProjects: ["packages/orchestrators-backlog"],
    })) as any;
    expect(updateRes.structuredContent.thread.title).toBe("Thread Alpha Renamed");
    expect(updateRes.structuredContent.thread.linkedProjects).toEqual(["packages/orchestrators-backlog"]);

    const addRes = (await call("app_add_thread_member", {
      threadId: thread.id,
      sessionId: missingUuid,
      alias: "Missing",
    })) as any;
    expect(addRes.structuredContent.added).toBe(true);

    const preview = (await call("app_reconcile_threads", {})) as any;
    expect(preview.isError).not.toBe(true);
    expect(preview.structuredContent.applied).toBe(false);
    expect(preview.structuredContent.removedCount).toBe(2);

    const applied = (await call("app_reconcile_threads", { apply: true })) as any;
    expect(applied.isError).not.toBe(true);
    expect(applied.structuredContent.applied).toBe(true);
    expect(applied.structuredContent.removedCount).toBe(2);
    const afterReconcile = (await call("app_get_thread", { id: thread.id })) as any;
    expect(afterReconcile.structuredContent.thread.members.map((m: any) => m.sessionId)).toEqual([liveUuid]);

    const removeRes = (await call("app_remove_thread_member", {
      threadId: thread.id,
      sessionId: liveUuid,
    })) as any;
    expect(removeRes.structuredContent.removed).toBe(true);

    const secondRes = (await call("app_create_thread", { name: "Thread Beta" })) as any;
    const second = secondRes.structuredContent.thread;
    const reorderRes = (await call("app_reorder_threads", { orderedIds: [second.id, thread.id] })) as any;
    expect(reorderRes.structuredContent.threads.map((t: any) => t.id)).toEqual([second.id, thread.id]);

    const listRes = (await call("app_list_threads", { project: "packages/orchestrators-backlog" })) as any;
    expect(listRes.structuredContent.threads.map((t: any) => t.id)).toEqual([thread.id]);

    const upsertThread = (await call("app_upsert_thread", { title: "Nope" })) as any;
    expect(upsertThread.isError).toBe(true);
    expect(upsertThread.content[0].text).toContain("Unknown tool");

    const deleteRes = (await call("app_delete_thread", { id: thread.id })) as any;
    expect(deleteRes.structuredContent.deleted).toBe(true);
    expect(deleteRes.structuredContent.memberSessionsDeleted).toBe(false);
    await created.server.close().catch(() => {});
  });

  test("MCP and standalone Panel share the same ThreadStore, and RecipientSchema enforces session IDs", async () => {
    const base = makeTempDir();
    const dataDir = path.join(base, "data");
    const brainDir = path.join(base, "brain");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(brainDir, { recursive: true });
    const panelHtmlPath = path.join(base, "panel.html");
    fs.writeFileSync(panelHtmlPath, "<!doctype html><html><body>panel fixture</body></html>", "utf8");

    const created = createGobpServer({ dataDir, brainRoot: brainDir });
    const token = "p".repeat(48);
    const panel = await startPanelServer({
      dataDir,
      callTool: created.callTool,
      panelHtmlPath,
      port: 0,
      token,
      guiBridgeDirs: [],
    });
    handles.push(panel);
    const panelUrl = panel.info.url;

    const createViaPanel = await fetch(`${panelUrl}/api/tool`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        name: "app_create_thread",
        args: {
          title: "Panel Thread",
          linkedProjects: ["packages/debugger"],
          harnessKind: "Moore",
        },
      }),
    });
    expect(createViaPanel.status).toBe(200);
    const createdPayload = (await createViaPanel.json()) as any;
    expect(createdPayload.isError).not.toBe(true);
    const threadId = createdPayload.structuredContent.thread.id;

    const listViaMcp = (await created.callTool("app_list_threads", {})) as any;
    expect(listViaMcp.structuredContent.threads.map((t: any) => t.id)).toEqual([threadId]);

    const openViaPanel = await fetch(`${panelUrl}/api/tool`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-gobp-token": token },
      body: JSON.stringify({ name: "open_threads_panel", args: {} }),
    });
    expect(openViaPanel.status).toBe(200);
    const openPayload = (await openViaPanel.json()) as any;
    expect(openPayload.structuredContent.threads.map((t: any) => t.title)).toEqual(["Panel Thread"]);

    const badRecipient = (await created.callTool("app_upsert_backlog_item", {
      title: "Bad recipient",
      body: "x",
      recipient: {
        mode: "target",
        conversationId: "not-a-session-id",
        role: "QA",
        typeName: "qa-reviewer",
        syntaxToken: "[QA]",
      },
    })) as any;
    expect(badRecipient.isError).toBe(true);

    const goodRecipient = (await created.callTool("app_upsert_backlog_item", {
      title: "Good recipient",
      body: "x",
      recipient: {
        mode: "target",
        conversationId: "ses_d70436f28ffeQDlhxv81Fbyfmo",
        role: "QA",
        typeName: "qa-reviewer",
        syntaxToken: "[QA]",
      },
      threadId,
      harnessKind: "OpenCode",
      depth: 0,
    })) as any;
    expect(goodRecipient.isError).not.toBe(true);
    expect(goodRecipient.structuredContent.item.recipient.conversationId).toBe("ses_d70436f28ffeQDlhxv81Fbyfmo");
    expect(goodRecipient.structuredContent.item.harnessKind).toBe("OpenCode");
    expect(goodRecipient.structuredContent.item.isOrchestrator).toBe(true);
  });
});
