import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_TTL_SEC,
  MAILBOX_DIR_ENV,
  MAILBOX_VERSION,
  MailboxStore,
  createMailboxEnvelope,
  defaultMailboxDir,
  formatUtcIso,
  isValidMessageId,
  mailboxFilterAll,
  mailboxFilterForHarness,
  serializeMailboxEnvelope,
  uniqueMailboxId,
} from "../src/mailbox.ts";
import {
  backlogItemToMailboxInput,
  mailboxEnvelopeToBacklogInput,
  sendBacklogItemToMailbox,
} from "../src/mailbox-bridge.ts";

function tempStore(label: string): { dir: string; store: MailboxStore } {
  const dir = mkdtempSync(join(tmpdir(), `moorefsm-mailbox-${label}-`));
  return { dir, store: MailboxStore.open(dir) };
}

function sampleInput() {
  return createMailboxEnvelope({
    id: "msg_1797890000_ab12",
    created_at: "2026-12-22T00:00:00Z",
    from: { harness: "turing", actor: "sisyphus", workspace: "/repo/app" },
    to: { harness: "moorefsm", actor: "debugger", channel: "release" },
    kind: "task",
    topic: "Verify state transition",
    body: "Run liveness check on checkout.co",
  });
}

describe("mailbox_v1 canonical store", () => {
  test("serializes with serde field order and omits undefined optional fields", () => {
    const env = sampleInput();
    const text = serializeMailboxEnvelope(env);
    const expected = {
      version: "mailbox_v1",
      id: "msg_1797890000_ab12",
      created_at: "2026-12-22T00:00:00Z",
      from: { harness: "turing", actor: "sisyphus", workspace: "/repo/app" },
      to: { harness: "moorefsm", actor: "debugger", channel: "release" },
      kind: "task",
      topic: "Verify state transition",
      body: "Run liveness check on checkout.co",
      pointers: [],
      status: "queued",
      ttl_sec: 86400,
    };
    expect(JSON.parse(text)).toEqual(expected);
    expect(text).toBe(JSON.stringify(expected, null, 2));
    expect(text).not.toContain("reply_to");
    expect(text).not.toContain("failure_reason");
  });

  test("roundtrip send, filter, claim, ack is session- and tool-agnostic", () => {
    const { dir, store } = tempStore("roundtrip");
    try {
      const saved = store.send(sampleInput());
      expect(saved.version).toBe(MAILBOX_VERSION);
      expect(saved.status).toBe("queued");
      expect(readFileSync(join(dir, "inbox", `${saved.id}.json`), "utf8")).toBe(
        serializeMailboxEnvelope(saved),
      );
      expect(readFileSync(join(dir, "outbox", `${saved.id}.json`), "utf8")).toBe(
        serializeMailboxEnvelope(saved),
      );

      const moore = store.listInbox(mailboxFilterForHarness("moorefsm"));
      expect(moore.length).toBe(1);
      expect(moore[0]!.id).toBe(saved.id);
      expect(store.listInbox({ harness: "claude", include_wildcards: false })).toEqual([]);
      expect(store.unreadCount(mailboxFilterAll())).toBe(1);

      const claimed = store.claim(saved.id);
      expect(claimed.status).toBe("claimed");
      expect(store.listOutbox(mailboxFilterAll())[0]!.status).toBe("claimed");

      const acked = store.ack(saved.id);
      expect(acked.status).toBe("acked");
      expect(store.listInbox(mailboxFilterAll())).toEqual([]);
      expect(store.listArchive(mailboxFilterAll()).length).toBe(1);
      expect(store.listOutbox(mailboxFilterAll())[0]!.status).toBe("acked");
      expect(store.unreadCount(mailboxFilterAll())).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("wildcard targets match harness filters only when include_wildcards is set", () => {
    const { dir, store } = tempStore("wildcard");
    try {
      store.send(
        createMailboxEnvelope({
          from: { harness: "cli", actor: "script" },
          to: { harness: "*", actor: "*" },
          kind: "event",
          topic: "broadcast",
          body: "hello all",
        }),
      );
      expect(store.listInbox({ harness: "moorefsm", include_wildcards: true }).length).toBe(1);
      expect(store.listInbox({ harness: "moorefsm", include_wildcards: false }).length).toBe(0);
      expect(store.listInbox(mailboxFilterAll()).length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("redacts secrets before persisting in topic, body, pointers, and failure reason", () => {
    const { dir, store } = tempStore("redact");
    try {
      const fakeKey = `sk-or-v1-${"a1b2c3d4e5f6".repeat(4)}`;
      const saved = store.send(
        createMailboxEnvelope({
          from: { harness: "cli", actor: "script" },
          kind: "alert",
          topic: `Leak test ${fakeKey}`,
          body: `Authorization: Bearer ${fakeKey}`,
          pointers: [`https://example.test/?key=${fakeKey}`],
        }),
      );
      expect(saved.topic).not.toContain(fakeKey);
      expect(saved.body).not.toContain(fakeKey);
      expect(saved.pointers.join(" ")).not.toContain(fakeKey);
      const disk = readFileSync(join(dir, "inbox", `${saved.id}.json`), "utf8");
      expect(disk).not.toContain(fakeKey);
      const failed = store.fail(saved.id, `timed out with ${fakeKey}`);
      expect(failed.failure_reason).toBeDefined();
      expect(failed.failure_reason).not.toContain(fakeKey);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects traversal and reserved Windows ids", () => {
    expect(isValidMessageId("")).toBe(false);
    expect(isValidMessageId("../evil")).toBe(false);
    expect(isValidMessageId("a/b")).toBe(false);
    expect(isValidMessageId("a\\b")).toBe(false);
    expect(isValidMessageId("foo:bar")).toBe(false);
    expect(isValidMessageId("CON")).toBe(false);
    expect(isValidMessageId("nul.json")).toBe(false);
    expect(isValidMessageId("trailing.")).toBe(false);
    expect(isValidMessageId(".hidden")).toBe(false);
    expect(isValidMessageId("msg_1797890000_ab12")).toBe(true);

    const { dir, store } = tempStore("invalid");
    try {
      expect(() => store.send({ ...sampleInput(), id: "../escape" })).toThrow(/invalid mailbox message id/);
      expect(() => store.claim("../escape")).toThrow(/invalid mailbox message id/);
      expect(() => store.ack("CON")).toThrow(/invalid mailbox message id/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("sanitizes party fields, strips workspace to basename, and drops invalid reply_to", () => {
    const { dir, store } = tempStore("sanitize");
    try {
      const fakeKey = `sk-or-v1-${"d4e5f6a7b8c9".repeat(4)}`;
      const saved = store.send(
        createMailboxEnvelope({
          from: {
            harness: ` cli ${fakeKey} `,
            actor: " script ",
            session_id: ` ${fakeKey} `,
            workspace: "/home/tester/Projects/repo-name",
          },
          to: { harness: " moorefsm ", actor: ` worker ${fakeKey} `, channel: " ", session_id: " conv-1 " },
          topic: "  topic  ",
          body: "  body  ",
          reply_to: "../escape",
        }),
      );
      expect(saved.from.harness).not.toContain(fakeKey);
      expect(saved.from.harness.startsWith("cli")).toBe(true);
      expect(saved.from.actor).toBe("script");
      expect(saved.from.session_id ?? "").not.toContain(fakeKey);
      expect(saved.from.workspace).toBe("repo-name");
      expect(saved.to.harness).toBe("moorefsm");
      expect(saved.to.actor).not.toContain(fakeKey);
      expect(saved.to.channel).toBeUndefined();
      expect(saved.to.session_id).toBe("conv-1");
      expect(saved.reply_to).toBeUndefined();
      expect(saved.topic).toBe("topic");
      expect(saved.body).toBe("body");
      const disk = readFileSync(join(dir, "inbox", `${saved.id}.json`), "utf8");
      expect(disk).not.toContain("/home/tester");

      const win = store.send(
        createMailboxEnvelope({
          id: "msg_win_path",
          from: { harness: "turing", actor: "x", workspace: "C:\\Users\\secret-user\\Projects\\repo-name" },
          topic: "t",
          body: "b",
          reply_to: "msg_parent_01",
        }),
      );
      expect(win.from.workspace).toBe("repo-name");
      expect(win.reply_to).toBe("msg_parent_01");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("claim locks, rejects double-claim, and ignores symlinks or mismatched files", () => {
    const { dir, store } = tempStore("guards");
    try {
      const saved = store.send(
        createMailboxEnvelope({ from: { harness: "moorefsm", actor: "a" }, topic: "t", body: "b" }),
      );
      const lock = join(dir, "inbox", `.${saved.id}.claim.lock`);
      writeFileSync(lock, "x");
      expect(() => store.claim(saved.id)).toThrow(/currently locked by another claimer/);
      rmSync(lock);
      expect(store.claim(saved.id).status).toBe("claimed");
      expect(() => store.claim(saved.id)).toThrow(/already claimed and cannot be claimed/);
      expect(() => store.send({ ...saved, id: saved.id })).toThrow(/already exists/);

      const foreign = store.send(
        createMailboxEnvelope({ id: "msg_foreign", from: { harness: "moorefsm", actor: "a" }, topic: "f", body: "b" }),
      );
      writeFileSync(join(dir, "inbox", "msg_evil.json"), serializeMailboxEnvelope(foreign));
      expect(store.listInbox(mailboxFilterAll()).some((m) => m.id === "msg_evil")).toBe(false);
      expect(() => store.claim("msg_evil")).toThrow(/does not match filename/);

      const outside = join(dir, "outside.json");
      writeFileSync(
        outside,
        serializeMailboxEnvelope(
          createMailboxEnvelope({ id: "msg_link", from: { harness: "moorefsm", actor: "a" }, topic: "l", body: "b" }),
        ),
      );
      const link = join(dir, "inbox", "msg_link.json");
      try {
        symlinkSync(outside, link);
        expect(store.listInbox(mailboxFilterAll()).some((m) => m.id === "msg_link")).toBe(false);
        expect(() => store.claim("msg_link")).toThrow(/rejected \(symlink/);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("fail moves envelope to deadletter and records a redacted reason", () => {
    const { dir, store } = tempStore("deadletter");
    try {
      const saved = store.send(
        createMailboxEnvelope({
          from: { harness: "moorefsm", actor: "watcher" },
          kind: "event",
          topic: "Gate failed",
          body: "Build check failed",
        }),
      );
      const failed = store.fail(saved.id, "timed out waiting");
      expect(failed.status).toBe("failed");
      expect(failed.failure_reason).toBe("timed out waiting");
      expect(store.listInbox(mailboxFilterAll())).toEqual([]);
      expect(store.listDeadletter(mailboxFilterAll()).length).toBe(1);
      expect(store.listOutbox(mailboxFilterAll())[0]!.status).toBe("failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("defaults, id shape, and timestamp shape match the Turing Rust implementation", () => {
    expect(defaultMailboxDir({ [MAILBOX_DIR_ENV]: "/tmp/custom-mailbox" })).toBe("/tmp/custom-mailbox");
    expect(defaultMailboxDir({ HOME: "/home/tester" }).endsWith(".langmatter/mailbox")).toBe(true);
    expect(formatUtcIso(1797890000)).toBe("2026-12-21T21:53:20Z");
    expect(uniqueMailboxId()).toMatch(/^msg_[0-9a-f]+_[0-9a-f]+_[0-9a-f]+$/);
    expect(uniqueMailboxId()).not.toBe(uniqueMailboxId());
    const env = createMailboxEnvelope({});
    expect(env.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(env.ttl_sec).toBe(DEFAULT_TTL_SEC);
    const sent = MailboxStore.open(mkdtempSync(join(tmpdir(), "moorefsm-mailbox-defaults-"))).send(
      createMailboxEnvelope({}),
    );
    expect(sent.from.harness).toBe("custom");
    expect(sent.from.actor).toBe("anonymous");
    expect(sent.kind).toBe("task");
    expect(sent.status).toBe("queued");
  });
});

describe("mailbox_v1 orchestrators-backlog bridge adapter", () => {
  test("converts backlog items to mailbox envelopes and back without thread coupling", () => {
    const item = {
      id: "bl-42",
      kind: "prompt",
      title: "Ship the website",
      body: "Make langmatter.ai presentable",
      status: "held",
      tags: ["release", "web"],
      recipient: {
        mode: "target" as const,
        conversationId: "conv-123",
        role: "web-worker",
        typeName: "frontend",
        syntaxToken: "@web-worker",
      },
      linkedProjects: ["packages/core-model"],
      harnessKind: "Google",
      createdAt: "2026-12-22T00:00:00Z",
    };
    const input = backlogItemToMailboxInput(item);
    expect(input.from?.harness).toBe("moorefsm");
    expect(input.to?.harness).toBe("antigravity");
    expect(input.to?.actor).toBe("web-worker");
    expect(input.to?.session_id).toBe("conv-123");
    expect(input.kind).toBe("task");
    expect(input.pointers).toContain("orchestrators-backlog:bl-42");
    expect(input.pointers).toContain("packages/core-model");

    const { dir, store } = tempStore("bridge");
    try {
      const saved = sendBacklogItemToMailbox(store, item);
      const round = mailboxEnvelopeToBacklogInput(saved);
      expect(round.kind).toBe("prompt");
      expect(round.title).toBe("Ship the website");
      expect(round.body).toBe("Make langmatter.ai presentable");
      expect(round.status).toBe("held");
      expect(round.tags).toContain("mailbox");
      expect(round.tags).toContain("from:moorefsm");
      expect(round.tags).toContain("release");
      expect(round.recipient).toEqual({
        mode: "target",
        conversationId: "conv-123",
        role: "web-worker",
        typeName: "antigravity",
        syntaxToken: "@web-worker",
      });
      expect(round.linkedProjects).toEqual(["packages/core-model"]);
      expect(round.harnessKind).toBe("Google");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("maps general recipients and acked status onto backlog input", () => {
    const { dir, store } = tempStore("bridge-general");
    try {
      const saved = store.send(
        createMailboxEnvelope({
          from: { harness: "antigravity", actor: "root" },
          to: {},
          kind: "event",
          topic: "Status ping",
          body: "done",
        }),
      );
      store.ack(saved.id);
      const acked = store.listArchive(mailboxFilterAll())[0]!;
      const input = mailboxEnvelopeToBacklogInput(acked);
      expect(input.kind).toBe("note");
      expect(input.status).toBe("sent");
      expect(input.recipient).toEqual({ mode: "general" });
      expect(input.sentAt).toBe(acked.created_at);
      expect(input.tags).toContain("from:antigravity");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
