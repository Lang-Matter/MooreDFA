import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BACKLOG_SCHEMA_VERSION, BacklogStore } from "../src/backlog-store.ts";
import {
  DEFAULT_REVIEW_POLICY,
  REVIEW_POLICY_PRESETS,
  ReviewSettingsStore,
  formatSpawnPolicyCharter,
  sanitizeReviewPolicyPatch,
  summarizeEffectivePolicy,
} from "../src/review-settings-store.ts";
import {
  assertContainedPath,
  hasUnsafeWindowsSyntax,
  isUnsafeObjectKey,
  isValidIsoTimestamp,
  isValidOpencodeSessionId,
  isValidSessionId,
  isValidUuid,
  redactSecrets,
  safeJsonParse,
  safeParseJsonStringArray,
  safeUnquoteJsonArg,
  sha256Hex,
  stripExtendedLengthPrefix,
} from "../src/security.ts";
import { DEFAULT_STALL_THRESHOLDS, STALL_TAXONOMY, detectStalledAgents } from "../src/stall-detector.ts";
import type { AgentNode, SessionTreeResult } from "../src/types.ts";

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

const UUID_SESSION = "11111111-1111-4111-8111-111111111111";
const UUID_ORCH = "22222222-2222-4222-8222-222222222222";
const UUID_SUB = "33333333-3333-4333-8333-333333333333";
const SES_OPENCODE = "ses_d70436f28ffeQDlhxv81Fbyfmo";

describe("combinatorial: BacklogStore CRUD, partial upsert, reorder, sanitize & backup", () => {
  test("full lifecycle matrix including partial-upsert preservation and control-char stripping", async () => {
    const dir = makeTmp("gobp-backlog-");
    const store = new BacklogStore(dir, [dir]);

    const a = await store.upsert({
      kind: "prompt",
      title: "Alpha\x00\x07Item",
      body: "Body alpha",
      status: "draft",
      tags: ["one", "ONE", "  two\x1f  ", ""],
      recipient: { mode: "target", conversationId: UUID_ORCH, role: "Lead\x08", typeName: "orchestrator", syntaxToken: "[Lead]" },
    });
    expect(a.title).toBe("AlphaItem");
    expect(a.tags).toEqual(["one", "two"]);
    expect(a.recipient.mode).toBe("target");
    if (a.recipient.mode === "target") {
      expect(a.recipient.role).toBe("Lead");
      expect(a.recipient.conversationId).toBe(UUID_ORCH);
    }

    // Partial upsert preserves omitted tags, recipient, kind, order, dispatchMode
    const aUpdated = await store.upsert({ id: a.id, title: a.title, body: a.body, status: "held" });
    expect(aUpdated.status).toBe("held");
    expect(aUpdated.title).toBe("AlphaItem");
    expect(aUpdated.body).toBe("Body alpha");
    expect(aUpdated.kind).toBe("prompt");
    expect(aUpdated.tags).toEqual(["one", "two"]);
    expect(aUpdated.recipient.mode).toBe("target");
    expect(aUpdated.order).toBe(a.order);

    // Omitting title on upsert rejects explicitly
    await expect(store.upsert({ id: a.id, status: "draft" } as any)).rejects.toThrow(/title/i);

    // Documented control-char & tag-cap bounds (max 20 unique tags, max 48 chars/tag)
    const manyTags = Array.from({ length: 25 }, (_, i) => `tag-${i}-${"x".repeat(60)}`);
    const tagBoundItem = await store.upsert({ title: "TagBounds", body: "b", tags: manyTags });
    expect(tagBoundItem.tags.length).toBe(20);
    for (const t of tagBoundItem.tags) {
      expect(t.length).toBeLessThanOrEqual(48);
    }
    expect(await store.delete(tagBoundItem.id)).toBe(true);

    const b = await store.upsert({
      kind: "note",
      title: "Beta",
      body: "Note body",
      status: "draft",
      dispatchMode: "spawn-new-orchestrator",
      newOrchestratorRole: "QA Lead",
    });
    expect(b.spawnScope).toBe("nested-sub-orchestrator");

    const c = await store.upsert({
      kind: "prompt",
      title: "Gamma",
      body: "Gamma body",
      status: "sent",
      recipient: { mode: "target", conversationId: SES_OPENCODE, role: "OC", typeName: "agent", syntaxToken: "[OC]" },
    });

    // Filtering combinations
    expect((await store.list({ status: "held" })).map((i) => i.id)).toEqual([a.id]);
    expect((await store.list({ kind: "note" })).map((i) => i.id)).toEqual([b.id]);
    expect((await store.list({ status: "sent" })).map((i) => i.id)).toEqual([c.id]);

    // Reorder permutations
    const reordered1 = await store.reorder([c.id, a.id, b.id]);
    expect(reordered1.map((i) => i.id)).toEqual([c.id, a.id, b.id]);
    const reordered2 = await store.reorder([b.id]); // partial reorder appends remainder
    expect(reordered2.map((i) => i.id)).toEqual([b.id, c.id, a.id]);

    // Backup export + preview + merge + corrupt schemaVersion rejections
    const backup = await store.exportBackup();
    expect(backup.schemaVersion).toBe(BACKLOG_SCHEMA_VERSION);
    expect(backup.itemCount).toBe(3);

    const badVersions: unknown[] = [0, 2, "1", null, 1.5];
    for (const v of badVersions) {
      const res = await store.importBackup(JSON.stringify({ schemaVersion: v, items: [] }), "preview");
      expect(res.ok).toBe(false);
      expect(res.applied).toBe(false);
      expect(res.errors[0]).toContain("schemaVersion");
    }

    const emptyRes = await store.importBackup("   ", "preview");
    expect(emptyRes.ok).toBe(false);
    const badRoot = await store.importBackup("[]", "preview");
    expect(badRoot.ok).toBe(false);
    const protoRes = await store.importBackup('{"__proto__":{"polluted":true}}', "preview");
    expect(protoRes.ok).toBe(false);

    // Import into fresh store: preview first (no write), then merge
    const dir2 = makeTmp("gobp-backlog-import-");
    const store2 = new BacklogStore(dir2, [dir2]);
    const preview = await store2.importBackup(backup.json, "preview");
    expect(preview.ok).toBe(true);
    expect(preview.applied).toBe(false);
    expect(preview.validCount).toBe(3);
    expect((await store2.list()).length).toBe(0);

    const merged = await store2.importBackup(backup.json, "merge");
    expect(merged.ok).toBe(true);
    expect(merged.applied).toBe(true);
    expect(merged.totalAfter).toBe(3);
    expect((await store2.list()).length).toBe(3);

    // Re-merge detects duplicates cleanly
    const remerge = await store2.importBackup(backup.json, "merge");
    expect(remerge.ok).toBe(true);
    expect(remerge.duplicateIds.length).toBe(3);
    expect(remerge.newIds.length).toBe(0);

    // Delete & missing delete
    expect(await store.delete(b.id)).toBe(true);
    expect(await store.delete(b.id)).toBe(false);
    expect((await store.list()).length).toBe(2);

    // Invalid recipient rejected
    await expect(
      store.upsert({
        title: "Bad recipient",
        body: "",
        recipient: { mode: "target", conversationId: "../escape", role: "x", typeName: "agent", syntaxToken: "[x]" },
      }),
    ).rejects.toThrow();
  });
});

describe("combinatorial: security.ts validators matrix", () => {
  test("session IDs, UUIDs, ISO timestamps, JSON safety, Windows syntax, containment, and secret redaction", () => {
    expect(isValidUuid(UUID_SESSION)).toBe(true);
    expect(isValidUuid(SES_OPENCODE)).toBe(false);
    expect(isValidUuid("not-a-uuid")).toBe(false);
    expect(isValidUuid(123)).toBe(false);

    expect(isValidOpencodeSessionId(SES_OPENCODE)).toBe(true);
    expect(isValidOpencodeSessionId("ses_short")).toBe(false);
    expect(isValidOpencodeSessionId("ses_bad/chars1234567890")).toBe(false);
    expect(isValidOpencodeSessionId(UUID_SESSION)).toBe(false);

    expect(isValidSessionId(UUID_SESSION)).toBe(true);
    expect(isValidSessionId(SES_OPENCODE)).toBe(true);
    expect(isValidSessionId("../etc/passwd")).toBe(false);
    expect(isValidSessionId("")).toBe(false);

    const validIsos = [
      "2026-12-21T15:00:00Z",
      "2026-12-21T15:00:00.123Z",
      "2026-12-21T15:00:00+02:30",
    ];
    for (const iso of validIsos) expect(isValidIsoTimestamp(iso)).toBe(true);

    const invalidIsos = [
      "",
      "2026-02-30T00:00:00Z",
      "2026-04-31T00:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-12-21T25:00:00Z",
      "2026-12-21T10:00:00\nZ",
      "2026-12-21T10:00:00+25:00",
    ];
    for (const iso of invalidIsos) expect(isValidIsoTimestamp(iso)).toBe(false);

    expect(isUnsafeObjectKey("__proto__")).toBe(true);
    expect(isUnsafeObjectKey("constructor")).toBe(true);
    expect(isUnsafeObjectKey("prototype")).toBe(true);
    expect(isUnsafeObjectKey("safeKey")).toBe(false);

    expect(() => safeJsonParse('{"__proto__":{"a":1}}')).toThrow();
    expect(() => safeJsonParse('{"constructor":{"a":1}}')).toThrow();
    expect(safeJsonParse<{ a: number }>('{"a":42}').a).toBe(42);

    expect(safeUnquoteJsonArg('"hello\\u0000world"')).toBe("helloworld");
    expect(safeUnquoteJsonArg(42)).toBeUndefined();
    expect(safeParseJsonStringArray(["a", 1, "b"])).toEqual(["a", "b"]);
    expect(safeParseJsonStringArray('["x","y"]')).toEqual(["x", "y"]);
    expect(safeParseJsonStringArray("invalid")).toEqual([]);
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

    expect(stripExtendedLengthPrefix("\\\\?\\C:\\Users\\test")).toBe("C:\\Users\\test");
    expect(hasUnsafeWindowsSyntax("\\\\server\\share\\file")).not.toBeNull();
    expect(hasUnsafeWindowsSyntax("C:\\temp\\CON")).not.toBeNull();
    expect(hasUnsafeWindowsSyntax("C:\\temp\\normal.txt")).toBeNull();

    const root = makeTmp("gobp-sec-");
    const inside = path.join(root, "sub", "file.json");
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.writeFileSync(inside, "{}", "utf8");
    expect(assertContainedPath(inside, [root])).toContain("file.json");
    expect(() => assertContainedPath(path.join(root, "..", "outside.json"), [root])).toThrow();

    const secrets = [
      ["sk-or-v1-1234567890abcdef1234", "[REDACTED:OPENROUTER_KEY]"],
      ["sk-ant-1234567890abcdef1234", "[REDACTED:ANTHROPIC_KEY]"],
      ["sk-proj-1234567890abcdef12345", "[REDACTED:OPENAI_KEY]"],
      ["ghp_1234567890abcdefghij12", "[REDACTED:GITHUB_TOKEN]"],
      ["AKIA1234567890ABCDEF", "[REDACTED:AWS_KEY]"],
      ["Bearer mySecretTokenValue1234", "[REDACTED:BEARER]"],
      ["https://alice:hunter2@example.com/path", "[REDACTED:URL_CREDS]"],
      ["https://example.com/?api_key=supersecret99&ok=1", "[REDACTED:QUERY_SECRET]"],
    ] as const;
    for (const [raw, marker] of secrets) {
      expect(redactSecrets(raw)).toContain(marker);
    }
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----";
    expect(redactSecrets(pem)).toBe("[REDACTED:PEM_KEY]");
  });
});

describe("combinatorial: ReviewSettingsStore inheritance & stall-detector", () => {
  test("Default -> Session -> Orchestrator -> Subagent override chain & sanitization", async () => {
    const dir = makeTmp("gobp-review-");
    const store = new ReviewSettingsStore(dir, [dir]);

    // Default only
    const dflt = await store.resolveEffective("subagent", UUID_SUB, [
      { scopeType: "session", scopeId: UUID_SESSION },
      { scopeType: "orchestrator", scopeId: UUID_ORCH },
    ]);
    expect(dflt.sources.ralphLoop).toBe("default");
    expect(dflt.effective.ralphLoop.minRounds).toBe(DEFAULT_REVIEW_POLICY.ralphLoop.minRounds);

    // Session preset
    await store.upsertScope({ scopeType: "session", scopeId: UUID_SESSION, preset: "fast-3-pass" });
    // Orchestrator overrides gates
    await store.upsertScope({
      scopeType: "orchestrator",
      scopeId: UUID_ORCH,
      patch: { gates: { minPassingScore: 9.25 }, spawnPolicy: { maxChildSubagents: 4 } },
    });
    // Subagent overrides ralphLoop.minRounds + notes (with secret redacted!)
    await store.upsertScope({
      scopeType: "subagent",
      scopeId: UUID_SUB,
      patch: { ralphLoop: { minRounds: 5 }, notes: "token=sk-ant-1234567890abcdef1234" },
    });

    const resolved = await store.resolveEffective("subagent", UUID_SUB, [
      { scopeType: "session", scopeId: UUID_SESSION },
      { scopeType: "orchestrator", scopeId: UUID_ORCH },
    ]);
    expect(resolved.effective.ralphLoop.minRounds).toBe(5);
    expect(resolved.sources.ralphLoop).toBe("subagent");
    expect(resolved.effective.gates.minPassingScore).toBe(9.25);
    expect(resolved.sources.gates).toBe("orchestrator");
    expect(resolved.effective.qaPipeline.preset).toBe(REVIEW_POLICY_PRESETS["fast-3-pass"].qaPipeline.preset);
    expect(resolved.sources.qaPipeline).toBe("session");
    expect(resolved.effective.spawnPolicy.maxChildSubagents).toBe(4);
    const badge = summarizeEffectivePolicy(resolved);
    expect(badge.preset).toBe("fast-3-pass");
    const charter = formatSpawnPolicyCharter(resolved.effective, "QA Worker");
    expect(charter).toContain("QA Worker");
    expect(charter).toContain("[REDACTED:ANTHROPIC_KEY]");
    expect(charter).not.toContain("sk-ant-1234567890abcdef1234");

    const sanitized = sanitizeReviewPolicyPatch({
      ralphLoop: { minRounds: 12 },
      gates: { minPassingScore: 9.75 },
      customProperties: { okKey: "value\x00clean" },
    });
    expect(sanitized.ralphLoop?.minRounds).toBe(12);
    expect(sanitized.gates?.minPassingScore).toBe(9.75);
    expect(sanitized.customProperties?.okKey).toBe("valueclean");

    // Out-of-range integers/scores fail closed (throw)
    expect(() => sanitizeReviewPolicyPatch({ ralphLoop: { minRounds: 9999 } })).toThrow(/0\.\.50/);
    expect(() => sanitizeReviewPolicyPatch({ ralphLoop: { minRounds: -1 } })).toThrow(/0\.\.50/);
    expect(() => sanitizeReviewPolicyPatch({ gates: { minPassingScore: 15 } })).toThrow(/minPassingScore/);

    // Invalid scopeId & scopeType fail closed
    await expect(
      store.upsertScope({ scopeType: "subagent", scopeId: "bad-id", patch: {} }),
    ).rejects.toThrow();
    await expect(
      store.upsertScope({ scopeType: "bogus" as any, scopeId: UUID_SUB, patch: {} }),
    ).rejects.toThrow();

    // Verify the remaining preset applies cleanly and removed presets are rejected
    await expect(
      store.upsertScope({ scopeType: "session", scopeId: UUID_SESSION, preset: "trinity-8-12" as never }),
    ).rejects.toThrow(/preset/i);
    for (const presetName of ["fast-3-pass"] as const) {
      const rec = await store.upsertScope({ scopeType: "session", scopeId: UUID_SESSION, preset: presetName });
      expect(rec.overrides.qaPipeline?.preset).toBe(presetName);
      expect(rec.overrides.ralphLoop?.minRounds).toBe(REVIEW_POLICY_PRESETS[presetName].ralphLoop.minRounds);
    }

    expect(await store.deleteScope("subagent", UUID_SUB)).toBe(true);
    expect(await store.deleteScope("subagent", UUID_SUB)).toBe(false);
  });

  test("detectStalledAgents covers taxonomy, healthy waiting_on_children, and FSM stagnation", () => {
    expect(STALL_TAXONOMY.length).toBeGreaterThanOrEqual(10);
    expect(DEFAULT_STALL_THRESHOLDS.reviewFailThreshold).toBe(3);

    const dir = makeTmp("gobp-stall-");
    const orchTx = path.join(dir, "orch.jsonl");
    const subTx = path.join(dir, "sub.jsonl");
    const nowMs = Date.parse("2026-12-21T15:00:00.000Z");
    const oldIso = new Date(nowMs - 1_200_000).toISOString();
    const freshIso = new Date(nowMs - 5_000).toISOString();

    fs.writeFileSync(
      orchTx,
      `${JSON.stringify({ type: "PLANNER_RESPONSE", createdAt: oldIso, toolCalls: [{ name: "invoke_subagent", args: {} }] })}\n`,
      "utf8",
    );
    fs.writeFileSync(
      subTx,
      `${JSON.stringify({ type: "PLANNER_RESPONSE", createdAt: freshIso, toolCalls: [] })}\n`,
      "utf8",
    );

    const subNode: AgentNode = {
      conversationId: UUID_SUB,
      parentConversationId: UUID_ORCH,
      parentLineage: [{ conversationId: UUID_ORCH, kind: "orchestrator", typeName: "root" }],
      kind: "subagent",
      status: "active",
      liveStatus: "running",
      statusSource: "transcript-mtime",
      typeName: "worker",
      role: "Worker",
      workspaceUris: [],
      createdAt: freshIso,
      lastSeenAt: freshIso,
      omaProof: { typeName: "worker", status: "oma-registered" },
      proof: {
        conversationId: UUID_SUB,
        parentConversationId: UUID_ORCH,
        parentLineage: [],
        kind: "subagent",
        status: "active",
        liveStatus: "running",
        statusSource: "transcript-mtime",
        typeName: "worker",
        workspaceUris: [],
        transcriptPath: subTx,
        transcriptUri: `file://${subTx}`,
        lineCount: 1,
        depth: 1,
        omaProof: { typeName: "worker", status: "oma-registered" },
        warnings: [],
      },
      children: [],
    };

    const orchNode: AgentNode = {
      conversationId: UUID_ORCH,
      parentLineage: [],
      kind: "orchestrator",
      status: "active",
      liveStatus: "idle",
      statusSource: "transcript-mtime",
      typeName: "root",
      role: "Root",
      workspaceUris: [],
      createdAt: oldIso,
      lastSeenAt: oldIso,
      omaProof: { typeName: "root", status: "oma-registered" },
      proof: {
        conversationId: UUID_ORCH,
        parentLineage: [],
        kind: "orchestrator",
        status: "active",
        liveStatus: "idle",
        statusSource: "transcript-mtime",
        typeName: "root",
        workspaceUris: [],
        transcriptPath: orchTx,
        transcriptUri: `file://${orchTx}`,
        lineCount: 1,
        depth: 0,
        omaProof: { typeName: "root", status: "oma-registered" },
        warnings: [],
      },
      children: [subNode],
    };

    const index = new Map<string, AgentNode>([
      [UUID_ORCH, orchNode],
      [UUID_SUB, subNode],
    ]);

    const healthyTree: SessionTreeResult = {
      sessionId: UUID_SESSION,
      root: orchNode,
      index,
      teams: [],
      warnings: [],
      stats: {
        nodeCount: 2,
        orchestratorCount: 1,
        subOrchestratorCount: 0,
        subagentCount: 1,
        runningCount: 1,
        idleCount: 1,
        killedCount: 0,
        maxDepthReached: 1,
        truncatedByLimits: false,
      },
      compliance: {
        compliant: true,
        totalNodes: 2,
        ownedAgentCount: 2,
        registeredOmaCount: 2,
        workspaceRegisteredCount: 0,
        pluginRegisteredCount: 0,
        customDefinedCount: 0,
        unregisteredCount: 0,
        unregisteredNodes: [],
        customDefinedNodes: [],
        warnings: [],
      },
      registrySize: 2,
      loadedAt: freshIso,
    };

    const healthyReport = detectStalledAgents(healthyTree, { nowMs, allowedRoots: [dir] });
    expect(healthyReport.waitingOnChildrenIds).toContain(UUID_ORCH);
    expect(healthyReport.autoRecoverableCount).toBe(0);
    expect(healthyReport.recoveryPlan).toBeNull();

    const stalledTree: SessionTreeResult = {
      ...healthyTree,
      teams: [
        {
          teamId: "team-stalled",
          filePath: path.join(dir, "team.json"),
          fileUri: `file://${path.join(dir, "team.json")}`,
          currentState: "TRINITY_QA",
          iteration: 9,
          maxIterations: 10,
          historyCount: 3,
          recentHistory: [
            { event: "FAIL", note: "round 1 fail" },
            { event: "FAIL", note: "round 2 fail" },
            { event: "REJECT", note: "round 3 reject" },
          ],
        },
      ],
    };
    const stalledReport = detectStalledAgents(stalledTree, { nowMs, allowedRoots: [dir] });
    expect(stalledReport.findings.some((f) => f.code === "REVIEW_OR_RALPH_LOOP_STAGNATION")).toBe(true);
    expect(stalledReport.autoRecoverableCount).toBeGreaterThanOrEqual(1);
    expect(stalledReport.recoveryPlan).not.toBeNull();
  });
});
