import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BACKLOG_SCHEMA_VERSION, BacklogStore } from "../src/backlog-store.ts";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-schema-fields-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("Backlog optional Thread/Session/HarnessKind schema fields", () => {
  test("persists additive fields on schemaVersion=1 and preserves them on partial updates", async () => {
    const dir = makeDir();
    const store = new BacklogStore(dir, [dir]);
    const created = await store.upsert({
      title: "Orchestrator Prompt",
      body: "do work",
      threadId: "thread_00000000-0000-4000-8000-000000000011",
      linkedProjects: ["packages/core-model", "PACKAGES/CORE-MODEL"],
      harnessKind: "Google",
      replyTarget: {
        threadId: "thread_00000000-0000-4000-8000-000000000011",
        sessionId: "ses_d70436f28ffeQDlhxv81Fbyfmo",
        agentId: "ses_d70436f28ffeQDlhxv81Fbyfmo",
        label: "Orchestrator",
      },
      depth: 0,
      isOrchestrator: true,
    });

    expect(created.linkedProjects).toEqual(["packages/core-model"]);
    expect(created.harnessKind).toBe("Google");
    expect(created.depth).toBe(0);
    expect(created.isOrchestrator).toBe(true);
    expect(created.replyTarget).toEqual({
      threadId: "thread_00000000-0000-4000-8000-000000000011",
      sessionId: "ses_d70436f28ffeQDlhxv81Fbyfmo",
      agentId: "ses_d70436f28ffeQDlhxv81Fbyfmo",
      label: "Orchestrator",
    });

    const updated = await store.upsert({
      id: created.id,
      title: created.title,
      body: "updated body",
      status: "held",
    });
    expect(updated.threadId).toBe(created.threadId);
    expect(updated.linkedProjects).toEqual(["packages/core-model"]);
    expect(updated.harnessKind).toBe("Google");
    expect(updated.depth).toBe(0);
    expect(updated.isOrchestrator).toBe(true);
    expect(updated.replyTarget).toEqual(created.replyTarget);

    const byThread = await store.list({ threadId: created.threadId });
    expect(byThread.map((i) => i.id)).toEqual([created.id]);
    expect((await store.list({ harnessKind: "google" as never })).map((i) => i.id)).toEqual([created.id]);
    expect((await store.list({ linkedProject: "PACKAGES/CORE-MODEL" })).map((i) => i.id)).toEqual([created.id]);
    expect((await store.list({ depth: 0, isOrchestrator: true })).map((i) => i.id)).toEqual([created.id]);

    const exported = await store.exportBackup();
    expect(exported.schemaVersion).toBe(BACKLOG_SCHEMA_VERSION);
    const exportedDoc = JSON.parse(exported.json) as { items: Array<Record<string, unknown>> };
    expect(exportedDoc.items[0]!.linkedProjects).toEqual(["packages/core-model"]);
    expect(exportedDoc.items[0]!.harnessKind).toBe("Google");

    const importedDir = makeDir();
    const importedStore = new BacklogStore(importedDir, [importedDir]);
    const merged = await importedStore.importBackup(exported.json, "merge");
    expect(merged.ok).toBe(true);
    const imported = (await importedStore.list())[0]!;
    expect(imported.threadId).toBe(created.threadId);
    expect(imported.harnessKind).toBe("Google");
    expect(imported.replyTarget).toEqual(created.replyTarget);
  });

  test("enforces Session=Orchestrator invariants and rejects invalid additive values", async () => {
    const dir = makeDir();
    const store = new BacklogStore(dir, [dir]);

    const depthZero = await store.upsert({
      title: "Depth Zero",
      body: "",
      depth: 0,
    });
    expect(depthZero.isOrchestrator).toBe(true);

    const orchOnly = await store.upsert({
      title: "Orchestrator Only",
      body: "",
      isOrchestrator: true,
    });
    expect(orchOnly.depth).toBe(0);

    await expect(
      store.upsert({ title: "Bad", body: "", depth: 0, isOrchestrator: false }),
    ).rejects.toThrow(/orchestrator/i);
    await expect(
      store.upsert({ title: "Bad", body: "", linkedProjects: ["../etc/passwd"] }),
    ).rejects.toThrow();
    await expect(
      store.upsert({ title: "Bad", body: "", harnessKind: "Cursor" as never }),
    ).rejects.toThrow();
    await expect(
      store.upsert({ title: "Bad", body: "", threadId: "../../etc/passwd" }),
    ).rejects.toThrow();
    await expect(
      store.upsert({ title: "Bad", body: "", depth: -1 }),
    ).rejects.toThrow();
  });
});
