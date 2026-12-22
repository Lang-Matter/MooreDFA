import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

const SERVICE_DIR = join(import.meta.dir, "..");
const LOOPBACK_ORIGIN = "http://127.0.0.1:4129";

let currentAuthHeaders: Record<string, string> = {};

function startTempServer(dir: string): { running: RunningDebuggerServer; mailboxDir: string } {
  const mailboxDir = join(dir, "mailbox");
  const running = startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot: SERVICE_DIR,
    dbPath: join(dir, "debugger.sqlite"),
    mailboxDir,
  });
  currentAuthHeaders = { ...running.authHeaders };
  return { running, mailboxDir };
}

function post(base: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: LOOPBACK_ORIGIN,
      ...currentAuthHeaders,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function get(base: string, path: string) {
  return fetch(base + path, { headers: { origin: LOOPBACK_ORIGIN } });
}

describe("mailbox_v1 HTTP API", () => {
  test("send, list inbox/outbox, claim, ack, and fail through loopback API with auth", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moorefsm-mailbox-api-"));
    const { running, mailboxDir } = startTempServer(dir);
    const base = running.url;
    try {
      const empty = await get(base, "/api/mailbox/inbox").then((r) => r.json() as Promise<any>);
      expect(empty.ok).toBe(true);
      expect(empty.messages).toEqual([]);

      const unauth = await fetch(base + "/api/mailbox/send", {
        method: "POST",
        headers: { "content-type": "application/json", origin: LOOPBACK_ORIGIN },
        body: JSON.stringify({ topic: "no auth", body: "x" }),
      });
      expect(unauth.status).toBe(401);

      const evilOrigin = await fetch(base + "/api/mailbox/send", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://evil.example", ...currentAuthHeaders },
        body: JSON.stringify({ topic: "evil", body: "x" }),
      });
      expect(evilOrigin.status).toBe(403);

      const fakeKey = `sk-or-v1-${"c3d4e5f6".repeat(6)}`;
      const sentRes = await post(base, "/api/mailbox/send", {
        from: { harness: "turing", actor: "sisyphus", workspace: "/repo/app" },
        to: { harness: "moorefsm", actor: "debugger", channel: "release" },
        kind: "task",
        topic: "Verify state transition",
        body: `Run liveness check with ${fakeKey}`,
        pointers: ["packages/core-model", "https://example.test/issue/1"],
      });
      expect(sentRes.status).toBe(200);
      const sent = await sentRes.json() as any;
      expect(sent.ok).toBe(true);
      expect(sent.message.version).toBe("mailbox_v1");
      expect(sent.message.status).toBe("queued");
      expect(sent.message.id).toMatch(/^msg_[0-9a-f]+_[0-9a-f]+_[0-9a-f]+$/);
      expect(sent.message.body).not.toContain(fakeKey);
      expect(existsSync(join(mailboxDir, "inbox", `${sent.message.id}.json`))).toBe(true);
      expect(existsSync(join(mailboxDir, "outbox", `${sent.message.id}.json`))).toBe(true);

      const inbox = await get(base, "/api/mailbox/inbox?harness=moorefsm").then((r) => r.json() as Promise<any>);
      expect(inbox.ok).toBe(true);
      expect(inbox.messages.length).toBe(1);
      expect(inbox.messages[0].id).toBe(sent.message.id);
      expect(inbox.total).toBe(1);
      expect(inbox.unread).toBe(1);

      const outbox = await get(base, "/api/mailbox/outbox?harness=moorefsm").then((r) => r.json() as Promise<any>);
      expect(outbox.messages.length).toBe(1);
      expect(outbox.messages[0].id).toBe(sent.message.id);

      const claimed = await post(base, "/api/mailbox/claim", { id: sent.message.id });
      expect(claimed.status).toBe(200);
      expect((await claimed.json() as any).message.status).toBe("claimed");
      const outAfterClaim = await get(base, "/api/mailbox/outbox").then((r) => r.json() as Promise<any>);
      expect(outAfterClaim.messages[0].status).toBe("claimed");

      const acked = await post(base, "/api/mailbox/ack", { id: sent.message.id });
      expect(acked.status).toBe(200);
      expect((await acked.json() as any).message.status).toBe("acked");
      const inboxAfter = await get(base, "/api/mailbox/inbox").then((r) => r.json() as Promise<any>);
      expect(inboxAfter.messages).toEqual([]);
      const archive = await get(base, "/api/mailbox/archive").then((r) => r.json() as Promise<any>);
      expect(archive.messages.length).toBe(1);
      expect(archive.messages[0].status).toBe("acked");
      const outboxAfter = await get(base, "/api/mailbox/outbox").then((r) => r.json() as Promise<any>);
      expect(outboxAfter.messages[0].status).toBe("acked");

      const second = await post(base, "/api/mailbox/send", {
        from: { harness: "antigravity", actor: "root" },
        kind: "alert",
        topic: "Build failed",
        body: "Pipeline red",
      }).then((r) => r.json() as Promise<any>);
      const failed = await post(base, "/api/mailbox/fail", { id: second.message.id, reason: "timed out waiting" });
      expect(failed.status).toBe(200);
      const failedBody = await failed.json() as any;
      expect(failedBody.message.status).toBe("failed");
      expect(failedBody.message.failure_reason).toBe("timed out waiting");
      const dead = await get(base, "/api/mailbox/deadletter").then((r) => r.json() as Promise<any>);
      expect(dead.messages.length).toBe(1);
      expect(dead.messages[0].id).toBe(second.message.id);

      const invalidId = await post(base, "/api/mailbox/ack", { id: "../escape" });
      expect(invalidId.status).toBe(400);
      const unknown = await post(base, "/api/mailbox/ack", { id: "msg_does_not_exist" });
      expect(unknown.status).toBe(404);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("consumes a Rust/Turing-shaped envelope written directly into the shared mailbox directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moorefsm-mailbox-shared-"));
    const { running, mailboxDir } = startTempServer(dir);
    const base = running.url;
    try {
      const id = "msg_1888abcd_1234_0";
      const envelope = {
        version: "mailbox_v1",
        id,
        created_at: "2026-12-22T00:00:00Z",
        from: { harness: "turing", actor: "sisyphus" },
        to: { harness: "moorefsm", actor: "debugger", channel: "release" },
        kind: "task",
        topic: "From Turing",
        body: "Cross-harness message",
        pointers: ["packages/core-model"],
        status: "queued",
        ttl_sec: 86400,
      };
      const serialized = JSON.stringify(envelope, null, 2);
      for (const sub of ["inbox", "outbox"]) {
        const dirPath = join(mailboxDir, sub);
        mkdirSync(dirPath, { recursive: true });
        writeFileSync(join(dirPath, `${id}.json`), serialized);
      }
      const inbox = await get(base, "/api/mailbox/inbox?harness=moorefsm").then((r) => r.json() as Promise<any>);
      expect(inbox.messages.length).toBe(1);
      expect(inbox.messages[0].id).toBe(id);
      expect(inbox.messages[0].from.harness).toBe("turing");
      const claudeOnly = await get(base, "/api/mailbox/inbox?harness=claude&wildcards=0").then(
        (r) => r.json() as Promise<any>,
      );
      expect(claudeOnly.messages).toEqual([]);
      const ackRes = await post(base, "/api/mailbox/ack", { id });
      expect(ackRes.status).toBe(200);
      const text = readFileSync(join(mailboxDir, "archive", `${id}.json`), "utf8");
      expect(JSON.parse(text).status).toBe("acked");
      expect(existsSync(join(mailboxDir, "inbox", `${id}.json`))).toBe(false);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects invalid input and keeps the frozen UI shell unmodified", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moorefsm-mailbox-invalid-"));
    const { running } = startTempServer(dir);
    const base = running.url;
    try {
      const badKind = await post(base, "/api/mailbox/send", { kind: "bogus", topic: "t", body: "b" });
      expect(badKind.status).toBe(400);
      const badField = await post(base, "/api/mailbox/send", { nope: true, topic: "t" });
      expect(badField.status).toBe(400);
      const badId = await post(base, "/api/mailbox/send", { id: "a/b", topic: "t" });
      expect(badId.status).toBe(400);
      const badTtl = await post(base, "/api/mailbox/send", { ttl_sec: -1 });
      expect(badTtl.status).toBe(400);
      const badStatus = await get(base, "/api/mailbox/inbox?status=weird");
      expect(badStatus.status).toBe(400);
      const summary = await get(base, "/api/mailbox").then((r) => r.json() as Promise<any>);
      expect(summary.ok).toBe(true);
      expect(summary.version).toBe("mailbox_v1");
      expect(summary.endpoints.inbox).toBe("GET /api/mailbox/inbox");

      const html = readFileSync(join(SERVICE_DIR, "public", "index.html"), "utf8");
      const shell = readFileSync(join(SERVICE_DIR, "public", "hollow-shell.js"), "utf8");
      expect(html).not.toContain("tab-inbox");
      expect(shell).toContain("tab-inbox");
      expect(shell).toContain("panel-inbox");
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
