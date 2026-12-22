import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MAX_THREADS,
  ThreadStore,
  THREAD_SCHEMA_VERSION,
  isValidThreadId,
  normalizeHarnessKind,
  normalizeLinkedProjects,
  parsePersistedThread,
} from "../src/thread-store.ts";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-threads-"));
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

describe("ThreadStore (linked_projects + Session=Orchestrator + HarnessKind)", () => {
  test("persists Thread CRUD with linkedProjects, HarnessKind, and Depth-0 Orchestrator members", async () => {
    const dir = makeDir();
    const store = new ThreadStore(dir, [dir]);
    const uuid = "20000000-0000-4000-8000-000000000002";
    const ses = "ses_d70436f28ffeQDlhxv81Fbyfmo";

    const created = await store.create({
      title: "Core Model Changes",
      linkedProjects: ["packages/core-model", "PACKAGES/CORE-MODEL", "  packages/debugger  "],
      harnessKind: "OpenCode",
      memberSessionIds: [uuid, ses],
    });

    expect(isValidThreadId(created.id)).toBe(true);
    expect(created.title).toBe("Core Model Changes");
    expect(created.name).toBe("Core Model Changes");
    expect(created.linkedProjects).toEqual(["packages/core-model", "packages/debugger"]);
    expect(created.harnessKind).toBe("OpenCode");
    expect(created.members.map((m) => m.sessionId)).toEqual([uuid, ses]);
    for (const member of created.members) {
      expect(member.depth).toBe(0);
      expect(member.isOrchestrator).toBe(true);
      expect(member.harnessKind).toBe("OpenCode");
    }

    const reopened = new ThreadStore(dir, [dir]);
    const listed = await reopened.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]!.linkedProjects).toEqual(["packages/core-model", "packages/debugger"]);

    const updated = await reopened.update(created.id, {
      name: "Renamed Thread",
      linkedProjects: ["packages/orchestrators-backlog"],
      archived: true,
    });
    expect(updated.title).toBe("Renamed Thread");
    expect(updated.linkedProjects).toEqual(["packages/orchestrators-backlog"]);
    expect(updated.archived).toBe(true);
    expect(await reopened.list()).toHaveLength(0);
    expect(await reopened.list({ includeArchived: true })).toHaveLength(1);
    expect(await reopened.list({ archived: true })).toHaveLength(1);

    const second = await reopened.create({ title: "Second", linkedProjects: ["tests/"] });
    const reordered = await reopened.reorder([second.id, created.id]);
    expect(reordered.map((t) => t.id)).toEqual([second.id, created.id]);

    expect(await reopened.delete(created.id)).toBe(true);
    expect(await reopened.delete(created.id)).toBe(false);
    expect((await reopened.list({ includeArchived: true })).map((t) => t.id)).toEqual([second.id]);
  });

  test("members are idempotent, preserve ses_ casing, and reconcile missing sessions", async () => {
    const dir = makeDir();
    const store = new ThreadStore(dir, [dir]);
    const liveUuid = "11111111-2222-4333-8444-555555555555";
    const missingUuid = "99999999-2222-4333-8444-555555555555";
    const ses = "ses_d70436f28ffeQDlhxv81Fbyfmo";

    const thread = await store.create({ title: "Mixed IDs" });
    const addedUuid = await store.addMember(thread.id, liveUuid.toUpperCase(), "QA", "Anthropic");
    expect(addedUuid.added).toBe(true);
    expect(addedUuid.thread.members[0]!.alias).toBe("QA");
    expect(addedUuid.thread.members[0]!.harnessKind).toBe("Anthropic");

    const duplicate = await store.addMember(thread.id, liveUuid, "QA Reviewer");
    expect(duplicate.added).toBe(false);
    expect(duplicate.thread.members).toHaveLength(1);
    expect(duplicate.thread.members[0]!.alias).toBe("QA Reviewer");

    const addedSes = await store.addMember(thread.id, ses);
    expect(addedSes.added).toBe(true);
    expect(addedSes.thread.members.map((m) => m.sessionId)).toContain(ses);

    const missing = await store.addMember(thread.id, missingUuid);
    expect(missing.added).toBe(true);

    const foundBySes = await store.findThreadsBySession(ses);
    expect(foundBySes.map((t) => t.id)).toEqual([thread.id]);

    const preview = await store.reconcileSessions([liveUuid, ses.toLowerCase()]);
    expect(preview.removedCount).toBe(1);
    expect(preview.affectedThreadIds).toEqual([thread.id]);
    const after = await store.get(thread.id);
    expect(after?.members.map((m) => m.sessionId.toLowerCase())).toEqual([liveUuid.toLowerCase(), ses.toLowerCase()]);

    const emptyThread = await store.create({
      title: "Becomes Empty",
      memberSessionIds: [missingUuid],
    });
    const removedAll = await store.reconcileSessions([liveUuid, ses.toLowerCase()]);
    expect(removedAll.removedCount).toBe(1);
    expect(removedAll.affectedThreadIds).toContain(emptyThread.id);
    const stillThere = await store.get(emptyThread.id);
    expect(stillThere).not.toBeNull();
    expect(stillThere!.members).toHaveLength(0);

    const removed = await store.removeMember(thread.id, liveUuid);
    expect(removed.removed).toBe(true);
    expect(removed.thread.members.map((m) => m.sessionId)).toEqual([ses]);
    const removedAgain = await store.removeMember(thread.id, liveUuid);
    expect(removedAgain.removed).toBe(false);
  });

  test("validates linkedProjects, HarnessKind, session IDs, forbidden fields, and schemaVersion", async () => {
    const dir = makeDir();
    const store = new ThreadStore(dir, [dir]);

    expect(normalizeLinkedProjects(["a/b", "A/B", " ", "c\\d"])).toEqual(["a/b", "c\\d"]);
    for (const unsafe of ["../etc/passwd", "/abs/path", "\\\\server\\share", "https://example.com/x", "C:\\tmp\\x", "a/../../b"]) {
      expect(() => normalizeLinkedProjects([unsafe])).toThrow();
    }
    expect(normalizeHarnessKind("google")).toBe("Google");
    expect(normalizeHarnessKind("OpenCode")).toBe("OpenCode");
    expect(() => normalizeHarnessKind("Cursor")).toThrow();

    await expect(store.create({ title: "Bad Project", linkedProjects: ["../x"] })).rejects.toThrow();
    await expect(store.create({ title: "Bad Harness", harnessKind: "Cursor" as never })).rejects.toThrow();
    await expect(store.create({ title: "Bad Member", memberSessionIds: ["../../etc/passwd"] })).rejects.toThrow();
    await expect(store.create({ title: "" })).rejects.toThrow();

    const parsedForbidden = parsePersistedThread({
      id: "thread_00000000-0000-4000-8000-000000000001",
      title: "Leaky",
      messages: ["secret"],
      createdAt: new Date().toISOString(),
      members: [],
    });
    expect(parsedForbidden.thread).toBeNull();

    const parsedOk = parsePersistedThread({
      id: "thread_00000000-0000-4000-8000-000000000002",
      name: "Named",
      linkedProjects: ["pkg/a"],
      harnessKind: "Moore",
      createdAt: "2026-01-01T00:00:00.000Z",
      members: [
        {
          sessionId: "20000000-0000-4000-8000-000000000002",
          addedAt: "2026-01-01T00:00:00.000Z",
          depth: 0,
          isOrchestrator: true,
        },
      ],
    });
    expect(parsedOk.thread?.title).toBe("Named");
    expect(parsedOk.thread?.name).toBe("Named");
    expect(parsedOk.thread?.linkedProjects).toEqual(["pkg/a"]);
    expect(parsedOk.thread?.harnessKind).toBe("Moore");
    expect(parsedOk.thread?.members[0]?.isOrchestrator).toBe(true);

    fs.writeFileSync(
      path.join(dir, "threads.json"),
      JSON.stringify({ schemaVersion: 2, updatedAt: new Date().toISOString(), threads: [] }),
      "utf8",
    );
    await expect(new ThreadStore(dir, [dir]).list()).rejects.toThrow(/schemaVersion/);

    expect(THREAD_SCHEMA_VERSION).toBe(1);
    expect(MAX_THREADS).toBeGreaterThan(0);
  });
});
