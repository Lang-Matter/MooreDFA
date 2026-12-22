import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BacklogStore, MAX_BODY_BYTES } from "../src/backlog-store.ts";
import { SecurityError } from "../src/security.ts";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-backlog-"));
  tempDirs.push(dir);
  return dir;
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

describe("BacklogStore", () => {
  test("persists CRUD operations across instances and preserves recipient/kind/tags on partial updates", async () => {
    const dir = makeDir();
    const store1 = new BacklogStore(dir, [dir]);

    const created = await store1.upsert({
      kind: "prompt",
      title: "Run QA Pass #1",
      body: "/oma-orchestration [QA] Check CSP",
      status: "held",
      tags: ["qa", "csp", "QA"],
      dispatchMode: "existing",
      recipient: {
        mode: "target",
        conversationId: "20000000-0000-4000-8000-000000000002",
        role: "QA",
        typeName: "qa-reviewer",
        syntaxToken: "[QA]",
      },
    });

    expect(created.tags).toEqual(["qa", "csp"]);
    expect(created.order).toBe(0);

    // Partial update omits recipient, tags, kind -> all preserved!
    const toggled = await store1.upsert({
      id: created.id,
      title: created.title,
      body: created.body,
      status: "draft",
    });
    expect(toggled.recipient.mode).toBe("target");
    expect(toggled.tags).toEqual(["qa", "csp"]);
    expect(toggled.kind).toBe("prompt");

    const spawnItem = await store1.upsert({
      kind: "prompt",
      title: "Spin up Security Orchestrator",
      body: "Audit all file containment paths",
      status: "draft",
      tags: ["security"],
      dispatchMode: "spawn-new-orchestrator",
      newOrchestratorRole: "Security Orchestrator",
      spawnScope: "new-session",
    });

    const store2 = new BacklogStore(dir, [dir]);
    expect((await store2.list()).length).toBe(2);
    expect((await store2.list({ dispatchMode: "spawn-new-orchestrator" })).length).toBe(1);
    expect((await store2.list({ tag: "CSP" })).length).toBe(1);
    expect((await store2.list({ conversationId: "20000000-0000-4000-8000-000000000002" })).length).toBe(1);

    const reordered = await store2.reorder([spawnItem.id, created.id]);
    expect(reordered.map((i) => i.id)).toEqual([spawnItem.id, created.id]);
    expect(reordered[0]?.order).toBe(0);

    const sent = await store2.upsert({
      id: created.id,
      title: "Run QA Pass #1",
      body: created.body,
      status: "sent",
    });
    expect(sent.status).toBe("sent");
    expect(sent.sentAt).toBeDefined();

    // Editing a sent item without changing status keeps sent + sentAt
    const editedSent = await store2.upsert({
      id: created.id,
      title: "Run QA Pass #1 (edited)",
      body: created.body,
    });
    expect(editedSent.status).toBe("sent");
    expect(editedSent.sentAt).toBe(sent.sentAt);

    expect(await store2.delete(created.id)).toBe(true);
    expect(await store2.delete("non-existent")).toBe(false);
    expect((await store2.list()).length).toBe(1);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith(".tmp-")).length).toBe(0);

    // Strips multiple control chars from title, tags, and newOrchestratorRole
    const stripped = await store2.upsert({
      title: "Control\x00 \x07Strip\x1b",
      body: "ok",
      tags: ["a\x00b\x07c\x1f"],
      dispatchMode: "spawn-new-orchestrator",
      newOrchestratorRole: "Lead\x00 \x08QA\x1b",
    });
    expect(stripped.title).toBe("Control Strip");
    expect(stripped.tags).toEqual(["abc"]);
    expect(stripped.newOrchestratorRole).toBe("Lead QA");

    // Fails closed on invalid/non-integer/future schemaVersion values
    for (const badVer of [2, 0, -1, 0.5, "2", "2.0.0", null, true, {}]) {
      const badDir = makeDir();
      fs.writeFileSync(
        path.join(badDir, "backlog.json"),
        JSON.stringify({ schemaVersion: badVer, updatedAt: new Date().toISOString(), items: [] }),
        "utf8",
      );
      const badStore = new BacklogStore(badDir, [badDir]);
      await expect(badStore.list()).rejects.toThrow(/schemaVersion/);
    }

    // Undo-restore using order: snap.order - 0.5 returns item 0 back to slot 0 with original createdAt
    const undoDir = makeDir();
    const undoStore = new BacklogStore(undoDir, [undoDir]);
    const a = await undoStore.upsert({ title: "First", body: "1", createdAt: "2026-01-01T00:00:00.000Z" });
    const b = await undoStore.upsert({ title: "Second", body: "2" });
    await undoStore.delete(a.id);
    await undoStore.upsert({
      id: a.id,
      title: a.title,
      body: a.body,
      order: a.order - 0.5,
      createdAt: a.createdAt,
    });
    const afterUndo = await undoStore.list();
    expect(afterUndo.map((i) => i.id)).toEqual([a.id, b.id]);
    expect(afterUndo[0]?.createdAt).toBe("2026-01-01T00:00:00.000Z");

    // Export / Import backup: preview makes zero writes, merge skips colliding IDs, rejects bad JSON/schema
    const exp = await undoStore.exportBackup();
    expect(exp.schemaVersion).toBe(1);
    expect(exp.itemCount).toBe(2);

    const mergePayload = JSON.stringify({
      schemaVersion: 1,
      items: [
        { ...a, title: "SHOULD NOT OVERWRITE" },
        { id: "new-imported-1", kind: "note", title: "Imported\x07 Note", body: "hello", status: "held", tags: ["imp"] },
      ],
    });
    const preview = await undoStore.importBackup(mergePayload, "preview");
    expect(preview.ok).toBe(true);
    expect(preview.applied).toBe(false);
    expect(preview.newIds).toEqual(["new-imported-1"]);
    expect(preview.duplicateIds).toEqual([a.id]);
    expect((await undoStore.list()).length).toBe(2);

    const merged = await undoStore.importBackup(mergePayload, "merge");
    expect(merged.ok).toBe(true);
    expect(merged.applied).toBe(true);
    const finalItems = await undoStore.list();
    expect(finalItems.length).toBe(3);
    expect(finalItems.find((i) => i.id === a.id)?.title).toBe("First");
    expect(finalItems.find((i) => i.id === "new-imported-1")?.title).toBe("Imported Note");

    const badImp = await undoStore.importBackup('{"schemaVersion":2,"items":[]}', "merge");
    expect(badImp.ok).toBe(false);
    expect(badImp.applied).toBe(false);
    const protoImp = await undoStore.importBackup('{"schemaVersion":1,"__proto__":{},"items":[]}', "merge");
    expect(protoImp.ok).toBe(false);

    // Pass 7 strict import validation & DoS caps
    const dosNulls = await undoStore.importBackup(
      JSON.stringify({ schemaVersion: 1, items: new Array(50_000).fill(null) }),
      "preview",
    );
    expect(dosNulls.ok).toBe(false);
    expect(dosNulls.errors[0]).toContain("2000");

    const dosDups = await undoStore.importBackup(
      JSON.stringify({
        schemaVersion: 1,
        items: Array.from({ length: 50_000 }, () => ({ id: a.id, title: "Dup", body: "" })),
      }),
      "preview",
    );
    expect(dosDups.ok).toBe(false);
    expect(dosDups.errors[0]).toContain("2000");

    const dupDedupe = await undoStore.importBackup(
      JSON.stringify({
        schemaVersion: 1,
        items: Array.from({ length: 100 }, () => ({ id: a.id, title: "Dup", body: "" })),
      }),
      "preview",
    );
    expect(dupDedupe.ok).toBe(true);
    expect(dupDedupe.duplicateIds).toEqual([a.id]);
    expect(dupDedupe.validCount).toBe(100);
    expect(dupDedupe.skippedCount).toBe(100);

    const manyBad = await undoStore.importBackup(
      JSON.stringify({ schemaVersion: 1, items: new Array(60).fill(null) }),
      "preview",
    );
    expect(manyBad.ok).toBe(true);
    expect(manyBad.skippedCount).toBe(60);
    expect(manyBad.errors.length).toBe(51);
    expect(manyBad.errors[50]).toContain("10 more error(s) omitted");

    const strictBad = await undoStore.importBackup(
      JSON.stringify({
        schemaVersion: 1,
        items: [
          { id: "x".repeat(508), title: "Long ID", body: "" },
          { id: "bad-date-1", title: "Bad Date", body: "", createdAt: "not-a-date" },
          { id: "bad-date-2", title: "Bad Updated", body: "", updatedAt: "bad" },
          { id: "bad-date-3", title: "Bad Sent", body: "", sentAt: "bad" },
          { id: "bad-kind", title: "Bad Kind", body: "", kind: "bogus" },
          { id: "bad-status", title: "Bad Status", body: "", status: "bogus" },
          { id: "bad-dispatch", title: "Bad Dispatch", body: "", dispatchMode: "bogus" },
          { id: "bad-scope", title: "Bad Scope", body: "", spawnScope: "bogus" },
          { id: "bad-target-1", title: "Bad Target UUID", body: "", recipient: { mode: "target", conversationId: "not-a-uuid" } },
          { id: "bad-target-2", title: "Missing Target ID", body: "", recipient: { mode: "target" } },
          {
            id: "clean-target",
            title: "Ctrl Target",
            body: "ok",
            recipient: {
              mode: "target",
              conversationId: "20000000-0000-4000-8000-000000000002",
              role: "Lead\x00\x07QA",
              typeName: "qa-\x1breviewer",
              syntaxToken: "[Lead\x00QA]",
            },
          },
        ],
      }),
      "merge",
    );
    expect(strictBad.ok).toBe(true);
    expect(strictBad.newIds).toEqual(["clean-target"]);
    expect(strictBad.skippedCount).toBe(10);
    const cleanedItem = (await undoStore.list()).find((i) => i.id === "clean-target");
    expect(cleanedItem?.recipient.mode).toBe("target");
    if (cleanedItem?.recipient.mode === "target") {
      expect(cleanedItem.recipient.role).toBe("LeadQA");
      expect(cleanedItem.recipient.typeName).toBe("qa-reviewer");
      expect(cleanedItem.recipient.syntaxToken).toBe("[LeadQA]");
    }
    await expect(undoStore.upsert({ id: "z".repeat(129), title: "Long ID", body: "" })).rejects.toThrow(SecurityError);

    // Pass 7 fixes: strict ISO-8601 calendar validation, upsert sentAt check, and truncated echoed errors
    for (const badTs of ["2026-02-30T00:00:00Z", "1", "0", "9999", "2026-13-01T00:00:00Z"]) {
      await expect(
        undoStore.upsert({ title: "Bad createdAt", body: "", createdAt: badTs }),
      ).rejects.toThrow(/Invalid createdAt/);
      await expect(
        undoStore.upsert({ title: "Bad sentAt", body: "", status: "sent", sentAt: badTs }),
      ).rejects.toThrow(/Invalid sentAt/);
      const impBadTs = await undoStore.importBackup(
        JSON.stringify({ schemaVersion: 1, items: [{ id: "ts-bad", title: "x", body: "", createdAt: badTs }] }),
        "preview",
      );
      expect(impBadTs.skippedCount).toBe(1);
    }

    const hugeEnum = "B".repeat(200_000);
    const hugeEnumRes = await undoStore.importBackup(
      JSON.stringify({ schemaVersion: 1, items: [{ id: "enum-bad", title: "x", body: "", kind: hugeEnum }] }),
      "preview",
    );
    expect(hugeEnumRes.skippedCount).toBe(1);
    expect(hugeEnumRes.errors[0]!.length).toBeLessThan(120);

    // Pass 8: Object.create(null) must not throw TypeError inside formatInvalidValue()
    await expect(
      undoStore.upsert({
        title: "Null proto kind",
        body: "",
        kind: Object.create(null) as "prompt",
      }),
    ).rejects.toThrow(/Invalid kind/);
  });

  test("cross-process concurrent upserts retain 50/50 items with zero temp or lock leftovers", async () => {
    const dir = makeDir();
    const worker = path.join(import.meta.dir, "helpers", "json-store-worker.ts");
    const runWorker = async (prefix: string) => {
      const proc = Bun.spawn([process.execPath, worker, "backlog", dir, prefix, "25"], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const stderr = await new Response(proc.stderr).text();
      const exitCode = await proc.exited;
      return { exitCode, stderr };
    };
    const results = await Promise.all([runWorker("aaaaaaaa"), runWorker("bbbbbbbb")]);
    for (const result of results) {
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
    }

    const store = new BacklogStore(dir, [dir]);
    const items = await store.list();
    expect(items.length).toBe(50);
    const titles = new Set(items.map((item) => item.title));
    expect(titles.size).toBe(50);
    for (let idx = 0; idx < 25; idx++) {
      expect(titles.has(`aaaaaaaa-${idx}`)).toBe(true);
      expect(titles.has(`bbbbbbbb-${idx}`)).toBe(true);
    }
    expect(fs.readdirSync(dir)).toEqual(["backlog.json"]);
  });

  test("recovers from a stale cross-process lockfile", async () => {
    const dir = makeDir();
    const store = new BacklogStore(dir, [dir]);
    const lockPath = path.join(dir, ".backlog.json.lock");
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999999, token: "stale", createdAt: new Date(0).toISOString() }),
      "utf8",
    );
    const stale = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, stale, stale);
    const item = await store.upsert({ title: "After stale lock", body: "ok" });
    expect(item.title).toBe("After stale lock");
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  test("serializes concurrent upserts and reads with zero lost updates", async () => {
    const dir = makeDir();
    const store = new BacklogStore(dir);
    const ops: Array<Promise<unknown>> = [];
    for (let idx = 0; idx < 15; idx++) {
      ops.push(store.upsert({ title: `Item ${idx}`, body: `Body ${idx}`, tags: ["batch"] }));
      if (idx % 3 === 0) {
        ops.push(store.list());
      }
    }
    await Promise.all(ops);
    expect((await store.list()).length).toBe(15);
  });

  test("enforces caps, enum validation, allowedBaseRoots before mkdir, and rejects unsafe JSON/dataDir", async () => {
    const dir = makeDir();
    const outside = path.join(makeDir(), "outside-sub");
    expect(() => new BacklogStore(outside, [dir])).toThrow(SecurityError);
    expect(fs.existsSync(outside)).toBe(false);

    const store = new BacklogStore(dir, [dir]);
    await expect(store.upsert({ title: "Too large", body: "x".repeat(MAX_BODY_BYTES + 10) })).rejects.toThrow(/exceeds/);
    await expect(
      store.upsert({ title: "Bad kind", body: "hi", kind: "bogus" as "prompt" }),
    ).rejects.toThrow(/Invalid kind/);
    await expect(
      store.upsert({ title: "Bad status", body: "hi", status: "bogus" as "draft" }),
    ).rejects.toThrow(/Invalid status/);
    await expect(
      store.upsert({ title: "Bad dispatch", body: "hi", dispatchMode: "bogus" as "existing" }),
    ).rejects.toThrow(/Invalid dispatchMode/);
    await expect(
      store.upsert({ title: "Bad scope", body: "hi", spawnScope: "bogus" as "new-session" }),
    ).rejects.toThrow(/Invalid spawnScope/);
    await expect(store.upsert({ id: "bad\nid", title: "Bad id", body: "hi" })).rejects.toThrow(SecurityError);

    expect(() => new BacklogStore("\\\\unc\\share\\backlog")).toThrow(SecurityError);
    expect(() => new BacklogStore(`${dir}:ads`)).toThrow(SecurityError);

    fs.writeFileSync(path.join(dir, "backlog.json"), '{"__proto__":{"bad":1},"items":[]}', "utf8");
    await expect(store.list()).rejects.toThrow(SecurityError);
  });
});
