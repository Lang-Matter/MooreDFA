import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildOpencodeTree,
  getDefaultOpencodeAgentsRoot,
  getDefaultOpencodeDataDir,
  getDefaultOpencodeDbPath,
  listOpencodeSessions,
  resolveSessionSource,
} from "../src/opencode-reader.ts";
import { getAgentProof, listAvailableSessions, loadSessionTree } from "../src/proof-reader.ts";
import { redactSecrets, SecurityError, sha256Hex, isValidSessionId } from "../src/security.ts";
import { detectStalledAgents } from "../src/stall-detector.ts";
import {
  CHILD_IDLE_ID,
  CHILD_KILLED_ID,
  CHILD_RUN_ID,
  createOpencodeFixtureDb,
  createSampleOpencodeFixture,
  FIXTURE_SECRET,
  GRANDCHILD_ID,
  ROOT_ID,
  SUB_ORCH_ID,
} from "./helpers/opencode-fixture.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "gobp-oc-reader-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

const NOW_MS = Date.parse("2026-12-19T10:00:05.000Z");

async function startExclusiveLocker(dbPath: string, holdMs: number, dir: string, name: string) {
  const signalPath = path.join(dir, `${name}.locked`);
  const script = path.join(import.meta.dir, "helpers", "sqlite-exclusive-locker.ts");
  const proc = Bun.spawn([process.execPath, script, dbPath, String(holdMs), signalPath], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const deadline = Date.now() + 3000;
  while (!fs.existsSync(signalPath)) {
    if (Date.now() > deadline) {
      proc.kill();
      throw new Error("sqlite locker did not acquire the exclusive lock in time");
    }
    await Bun.sleep(5);
  }
  return proc;
}

function makeOmaRoot(base: string): string {
  const omaRoot = path.join(base, "oma-agents");
  fs.mkdirSync(omaRoot, { recursive: true });
  fs.writeFileSync(
    path.join(omaRoot, "qa-reviewer.md"),
    "---\nname: qa-reviewer\ndescription: Audits security and code health\n---\nBody\n",
    "utf8",
  );
  return omaRoot;
}

describe("OpenCode session adapter", () => {
  test("lists top-level sessions newest first with child counts and subagent tagging", () => {
    const base = makeTempDir();
    const fx = createSampleOpencodeFixture(base);
    // Add a second top-level session that is newer than the sample root to verify newest-first ordering.
    const newerRootId = "ses_newerroot7ffeZl8d6B4b68RbwE";
    const db = new Database(fx.dbPath, { readwrite: true });
    db.prepare(
      `INSERT INTO session_v2 (id, parent_id, directory, title, agent, model, time_created, time_updated, time_idle)
       VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?)`,
    ).run(
      newerRootId,
      fx.rootDir,
      "Newer Root Session",
      JSON.stringify({ id: "openrouter/model-new", providerID: "openrouter" }),
      NOW_MS - 2_000,
      NOW_MS - 500,
      NOW_MS - 500,
    );
    db.close();

    const sessions = listAvailableSessions({
      opencodeDbPath: fx.dbPath,
      omaAgentsRoot: makeOmaRoot(base),
      nowMs: NOW_MS,
      runningThresholdMs: 90_000,
    });

    expect(sessions.length).toBe(7);
    expect(sessions[0]!.sessionId).toBe(newerRootId);
    expect(sessions[0]!.isLikelySubagent).toBe(false);
    expect(sessions[1]!.sessionId).toBe(ROOT_ID);
    expect(sessions.filter((s) => !s.isLikelySubagent).map((s) => s.sessionId)).toEqual([newerRootId, ROOT_ID]);

    const rootSummary = sessions.find((s) => s.sessionId === ROOT_ID)!;
    expect(rootSummary.hasChildren).toBe(true);
    expect(rootSummary.childCount).toBe(4);
    expect(rootSummary.transcriptPath).toBe(fs.realpathSync.native(fx.dbPath));
    expect(rootSummary.transcriptUri.startsWith("file:///")).toBe(true);
    expect(rootSummary.sizeBytes).toBeGreaterThan(0);
    expect(rootSummary.liveStatus).toBe("idle");

    const runningChild = sessions.find((s) => s.sessionId === CHILD_RUN_ID)!;
    expect(runningChild.isLikelySubagent).toBe(true);
    expect(runningChild.liveStatus).toBe("running");

    const killedChild = sessions.find((s) => s.sessionId === CHILD_KILLED_ID)!;
    expect(killedChild.isLikelySubagent).toBe(true);
    expect(killedChild.liveStatus).toBe("idle"); // SessionSummary excludes killed; parent-child flagged instead

    // Children are ordered newest-updated first after all top-level sessions.
    const firstChildIdx = sessions.findIndex((s) => s.isLikelySubagent);
    expect(sessions.slice(firstChildIdx).every((s) => s.isLikelySubagent)).toBe(true);
    expect(sessions[firstChildIdx]!.sessionId).toBe(CHILD_RUN_ID);
  });

  test("builds the root -> sub-orchestrator -> subagent tree with liveStatus, models, workspace URIs, OMA proof, and compliance", () => {
    const base = makeTempDir();
    const fx = createSampleOpencodeFixture(base);
    const omaRoot = makeOmaRoot(base);

    const tree = loadSessionTree(ROOT_ID, {
      opencodeDbPath: fx.dbPath,
      omaAgentsRoot: omaRoot,
      nowMs: NOW_MS,
      runningThresholdMs: 90_000,
    });

    expect(tree.sessionId).toBe(ROOT_ID);
    expect(tree.root.conversationId).toBe(ROOT_ID);
    expect(tree.stats).toEqual({
      nodeCount: 6,
      orchestratorCount: 1,
      subOrchestratorCount: 1,
      subagentCount: 4,
      runningCount: 2,
      idleCount: 3,
      killedCount: 1,
      maxDepthReached: 2,
      truncatedByLimits: false,
    });

    const root = tree.root;
    expect(root.kind).toBe("orchestrator");
    expect(root.typeName).toBe("orchestrator");
    expect(root.role).toBe("Root Orchestrator Session");
    expect(root.status).toBe("active");
    expect(root.liveStatus).toBe("idle");
    expect(root.statusSource).toBe("opencode-db");
    expect(root.resolvedModel).toBe("openrouter/model-root");
    expect(root.omaProof.status).toBe("custom-defined");
    expect(root.proof.invocationProof).toBeUndefined();
    expect(root.proof.transcriptPath).toBe(fs.realpathSync.native(fx.dbPath));
    expect(root.proof.transcriptUri.startsWith("file:///")).toBe(true);
    expect(root.proof.lineCount).toBe(5);
    expect(root.createdAt).toBe("2026-12-19T10:00:00.000Z");
    expect(root.lastSeenAt).toBe("2026-12-19T10:00:02.000Z");
    expect(root.workspaceUris).toHaveLength(1);
    expect(root.workspaceUris[0]).toContain("workspace%20alpha");

    const subOrch = tree.index.get(SUB_ORCH_ID)!;
    expect(subOrch.kind).toBe("sub-orchestrator");
    expect(subOrch.typeName).toBe("sub-orchestrator");
    expect(subOrch.liveStatus).toBe("running");
    expect(subOrch.parentConversationId).toBe(ROOT_ID);
    expect(subOrch.resolvedModel).toBe("openrouter/model-sub");
    expect(subOrch.proof.parentModel).toBe("openrouter/model-root");
    expect(subOrch.parentLineage.map((p) => p.conversationId)).toEqual([ROOT_ID, SUB_ORCH_ID]);
    expect(subOrch.children.map((c) => c.conversationId)).toEqual([GRANDCHILD_ID]);
    expect(subOrch.omaProof.status).toBe("unregistered");

    const runningChild = tree.index.get(CHILD_RUN_ID)!;
    expect(runningChild.kind).toBe("subagent");
    expect(runningChild.typeName).toBe("backend-engineer");
    expect(runningChild.role).toBe("Running Worker");
    expect(runningChild.liveStatus).toBe("running");
    expect(runningChild.proof.invocationProof).toBeDefined();
    expect(runningChild.proof.invocationProof!.toolName).toBe("subagent");
    expect(runningChild.proof.invocationProof!.transcriptPath).toBe(fs.realpathSync.native(fx.dbPath));
    expect(runningChild.proof.invocationProof!.sha256ExcerptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(runningChild.proof.invocationProof!.lineNumber).toBe(3); // seq 2 + 1
    expect(runningChild.proof.invocationProof!.byteOffset).toBe(1); // part ordinal
    expect(runningChild.proof.invocationProof!.rawExcerptRedacted).not.toContain(FIXTURE_SECRET);
    expect(runningChild.proof.invocationProof!.rawExcerptRedacted).toContain("[REDACTED:GITHUB_TOKEN]");

    // Hash is SHA-256 over the *redacted* excerpt, never the raw secret-bearing payload.
    const rawDb = new Database(fx.dbPath, { readonly: true });
    const partRow = rawDb
      .query("SELECT data FROM session_part WHERE message_id = ? AND ordinal = 1")
      .get("msg_root_spawn_run") as { data: string };
    rawDb.close();
    const redactedFull = redactSecrets(partRow.data);
    expect(runningChild.proof.invocationProof!.sha256ExcerptHash).toBe(
      sha256Hex(Buffer.from(redactedFull, "utf8")),
    );
    expect(runningChild.proof.invocationProof!.rawExcerptRedacted).toBe(redactedFull);
    expect(runningChild.proof.invocationProof!.rawExcerptRedacted).not.toContain(FIXTURE_SECRET);

    const idleChild = tree.index.get(CHILD_IDLE_ID)!;
    expect(idleChild.liveStatus).toBe("idle");
    expect(idleChild.resolvedModel).toBe("openrouter/fallback-model"); // from latest assistant message

    const killedChild = tree.index.get(CHILD_KILLED_ID)!;
    expect(killedChild.liveStatus).toBe("killed");
    expect(killedChild.status).toBe("killed");
    expect(killedChild.statusSource).toBe("kill-proof");
    expect(killedChild.proof.killProof).toBeDefined();
    expect(killedChild.proof.killProof!.toolName).toBe("session_v2.archive");
    expect(killedChild.proof.killProof!.sha256ExcerptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(killedChild.proof.transcriptUri).toBe(killedChild.proof.killProof!.transcriptUri);

    const grandchild = tree.index.get(GRANDCHILD_ID)!;
    expect(grandchild.kind).toBe("subagent");
    expect(grandchild.typeName).toBe("qa-reviewer");
    expect(grandchild.omaProof.status).toBe("oma-registered");
    expect(grandchild.omaProof.definitionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(grandchild.parentLineage.map((p) => p.conversationId)).toEqual([ROOT_ID, SUB_ORCH_ID, GRANDCHILD_ID]);

    expect(tree.registrySize).toBe(1);
    expect(tree.compliance.compliant).toBe(false);
    expect(tree.compliance.totalNodes).toBe(6);
    expect(tree.compliance.ownedAgentCount).toBe(5);
    expect(tree.compliance.registeredOmaCount).toBe(1);
    expect(tree.compliance.unregisteredCount).toBe(4);

    expect(getAgentProof(tree, CHILD_RUN_ID)?.conversationId).toBe(CHILD_RUN_ID);
    expect(getAgentProof(tree, GRANDCHILD_ID)?.conversationId).toBe(GRANDCHILD_ID);
    expect(getAgentProof(ROOT_ID, CHILD_RUN_ID, { opencodeDbPath: fx.dbPath, omaAgentsRoot: omaRoot })).not.toBeNull();
    expect(getAgentProof(tree, "not-a-uuid")).toBeNull();
  });

  test("child session ID lookup walks parent_id to the root while keeping every node addressable", () => {
    const base = makeTempDir();
    const fx = createSampleOpencodeFixture(base);
    const omaRoot = makeOmaRoot(base);

    const fromChild = loadSessionTree(SUB_ORCH_ID, {
      opencodeDbPath: fx.dbPath,
      omaAgentsRoot: omaRoot,
      nowMs: NOW_MS,
      runningThresholdMs: 90_000,
    });
    expect(fromChild.sessionId).toBe(ROOT_ID);
    expect(fromChild.root.conversationId).toBe(ROOT_ID);
    expect(fromChild.stats.nodeCount).toBe(6);
    expect(fromChild.index.has(SUB_ORCH_ID)).toBe(true);
    expect(fromChild.index.has(GRANDCHILD_ID)).toBe(true);

    const fromGrandchild = loadSessionTree(GRANDCHILD_ID, {
      opencodeDbPath: fx.dbPath,
      omaAgentsRoot: omaRoot,
      nowMs: NOW_MS,
    });
    expect(fromGrandchild.sessionId).toBe(ROOT_ID);
    expect(fromGrandchild.stats.nodeCount).toBe(6);
    expect(getAgentProof(fromGrandchild, GRANDCHILD_ID)?.conversationId).toBe(GRANDCHILD_ID);
  });

  test("guards against cycles, maxDepth, and maxNodes", () => {
    const base = makeTempDir();
    const T0 = NOW_MS - 5_000;
    const selfId = "ses_selfcycle0001feQDlhxv81Fbyfmo";
    const dbPath = createOpencodeFixtureDb(base, "cycle.db", {
      sessions: [
        {
          id: selfId,
          parentId: selfId,
          directory: base,
          title: "Self Cycle",
          timeCreated: T0,
          timeUpdated: T0 + 10,
          timeIdle: T0 + 10,
        },
      ],
    });
    const tree = loadSessionTree(selfId, { opencodeDbPath: dbPath, omaAgentsRoot: makeOmaRoot(base), nowMs: NOW_MS });
    expect(tree.stats.nodeCount).toBe(1);
    expect(tree.warnings.some((w) => w.code === "CYCLE_DETECTED")).toBe(true);

    // Depth & node limits on the sample hierarchy.
    const fx = createSampleOpencodeFixture(makeTempDir());
    const omaRoot = makeOmaRoot(base);
    const depthTree = loadSessionTree(ROOT_ID, {
      opencodeDbPath: fx.dbPath,
      omaAgentsRoot: omaRoot,
      nowMs: NOW_MS,
      maxDepth: 1,
    });
    expect(depthTree.stats.nodeCount).toBe(5);
    expect(depthTree.stats.truncatedByLimits).toBe(true);
    expect(depthTree.warnings.some((w) => w.code === "MAX_DEPTH_REACHED")).toBe(true);
    expect(depthTree.index.has(GRANDCHILD_ID)).toBe(false);

    const nodesTree = loadSessionTree(ROOT_ID, {
      opencodeDbPath: fx.dbPath,
      omaAgentsRoot: omaRoot,
      nowMs: NOW_MS,
      maxNodes: 2,
    });
    expect(nodesTree.stats.nodeCount).toBeLessThanOrEqual(2);
    expect(nodesTree.stats.truncatedByLimits).toBe(true);
    expect(nodesTree.warnings.some((w) => w.code === "MAX_NODES_REACHED")).toBe(true);
  });

  test("waits on PRAGMA busy_timeout during BEGIN EXCLUSIVE contention and builds the tree cleanly", async () => {
    const base = makeTempDir();
    const fx = createSampleOpencodeFixture(base);
    const omaRoot = makeOmaRoot(base);
    const proc = await startExclusiveLocker(fx.dbPath, 400, base, "short");
    try {
      const tree = loadSessionTree(ROOT_ID, {
        opencodeDbPath: fx.dbPath,
        omaAgentsRoot: omaRoot,
        nowMs: NOW_MS,
        runningThresholdMs: 90_000,
      });
      expect(tree.sessionId).toBe(ROOT_ID);
      expect(tree.stats.nodeCount).toBe(6);
      expect(await proc.exited).toBe(0);
    } finally {
      if (proc.exitCode === null) proc.kill();
    }
  }, 15_000);

  test("propagates SQLITE_BUSY during BEGIN EXCLUSIVE contention instead of reporting a missing session_v2 table", async () => {
    const base = makeTempDir();
    const fx = createSampleOpencodeFixture(base);
    const omaRoot = makeOmaRoot(base);
    const proc = await startExclusiveLocker(fx.dbPath, 12_000, base, "long");
    try {
      let caught: unknown;
      try {
        loadSessionTree(ROOT_ID, {
          opencodeDbPath: fx.dbPath,
          omaAgentsRoot: omaRoot,
          nowMs: NOW_MS,
          runningThresholdMs: 90_000,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toMatch(/SQLITE_BUSY|locked/i);
      expect(message).not.toMatch(/no session_v2 table|missing the id column/i);
    } finally {
      proc.kill();
      await proc.exited;
    }
  }, 20_000);

  test("redacts secret-looking strings in titles/excerpts and validates identifiers", () => {
    const base = makeTempDir();
    const antKey = `sk-ant-${"A".repeat(24)}`;
    const id = "ses_secret000001feQDlhxv81Fbyfmo";
    const T0 = NOW_MS - 5_000;
    const dbPath = createOpencodeFixtureDb(base, "secret.db", {
      sessions: [
        {
          id,
          parentId: null,
          directory: path.join(base, "dir with secret " + antKey),
          title: `Title with secret ${antKey}`,
          timeCreated: T0,
          timeUpdated: T0 + 5,
          timeIdle: T0 + 5,
        },
      ],
    });
    const tree = loadSessionTree(id, { opencodeDbPath: dbPath, omaAgentsRoot: makeOmaRoot(base), nowMs: NOW_MS });
    expect(tree.root.role).not.toContain(antKey);
    expect(tree.root.role).toContain("[REDACTED:ANTHROPIC_KEY]");
    expect(tree.root.workspaceUris.join(" ")).not.toContain(antKey);
    expect(tree.root.workspaceUris.join(" ")).toContain("[REDACTED:ANTHROPIC_KEY]");

    expect(() =>
      loadSessionTree("not-a-uuid", { opencodeDbPath: dbPath, omaAgentsRoot: makeOmaRoot(base) }),
    ).toThrow(SecurityError);
    expect(() =>
      loadSessionTree("../etc/passwd", { opencodeDbPath: dbPath, omaAgentsRoot: makeOmaRoot(base) }),
    ).toThrow(SecurityError);
    expect(isValidSessionId(id)).toBe(true);
    expect(isValidSessionId("not-a-uuid")).toBe(false);
    expect(isValidSessionId("ses_short")).toBe(false);
    expect(isValidSessionId("ses_../../etc")).toBe(false);

    // Missing / unreadable databases degrade cleanly.
    const missing = path.join(base, "missing.db");
    expect(listAvailableSessions({ opencodeDbPath: missing })).toEqual([]);
    expect(() => loadSessionTree(id, { opencodeDbPath: missing })).toThrow(/OpenCode database not found/);
  });

  test("source resolution honors explicit db, source flag, brain_dir, and env overrides", () => {
    const prevDb = process.env.GOBP_OPENCODE_DB;
    const prevSource = process.env.GOBP_SESSION_SOURCE;
    try {
      delete process.env.GOBP_OPENCODE_DB;
      delete process.env.GOBP_SESSION_SOURCE;

      expect(resolveSessionSource({})).toEqual({ source: "antigravity" });
      expect(resolveSessionSource({ brainRoot: "/tmp/brain" })).toEqual({ source: "antigravity" });
      expect(resolveSessionSource({ opencodeDbPath: "/tmp/oc.db" })).toEqual({
        source: "opencode",
        opencodeDbPath: "/tmp/oc.db",
      });
      expect(resolveSessionSource({ opencodeDbPath: "/tmp/oc.db", brainRoot: "/tmp/brain" })).toEqual({
        source: "opencode",
        opencodeDbPath: "/tmp/oc.db",
      });
      const forced = resolveSessionSource({ sessionSource: "opencode" });
      expect(forced.source).toBe("opencode");
      expect(forced.opencodeDbPath).toBe(getDefaultOpencodeDbPath());
      expect(resolveSessionSource({ sessionSource: "antigravity", opencodeDbPath: "/tmp/oc.db" })).toEqual({
        source: "antigravity",
      });

      process.env.GOBP_OPENCODE_DB = "/tmp/env-oc.db";
      expect(resolveSessionSource({})).toEqual({ source: "opencode", opencodeDbPath: "/tmp/env-oc.db" });
      expect(resolveSessionSource({ brainRoot: "/tmp/brain" })).toEqual({ source: "antigravity" });
      process.env.GOBP_SESSION_SOURCE = "antigravity";
      expect(resolveSessionSource({ opencodeDbPath: "/tmp/oc.db" })).toEqual({ source: "antigravity" });
    } finally {
      if (prevDb === undefined) delete process.env.GOBP_OPENCODE_DB;
      else process.env.GOBP_OPENCODE_DB = prevDb;
      if (prevSource === undefined) delete process.env.GOBP_SESSION_SOURCE;
      else process.env.GOBP_SESSION_SOURCE = prevSource;
    }

    expect(getDefaultOpencodeDbPath().endsWith(path.join("opencode", "opencode.db"))).toBe(true);
    expect(getDefaultOpencodeDataDir().endsWith(path.join("opencode", "orchestrator-backlog"))).toBe(true);
    expect(getDefaultOpencodeAgentsRoot().endsWith(path.join("opencode", "agents"))).toBe(true);
  });

  test("stall detector works without crashing on OpenCode trees and never reads the SQLite DB as a transcript tail", () => {
    const base = makeTempDir();
    const fx = createSampleOpencodeFixture(base);
    const omaRoot = makeOmaRoot(base);
    const tree = loadSessionTree(ROOT_ID, {
      opencodeDbPath: fx.dbPath,
      omaAgentsRoot: omaRoot,
      nowMs: NOW_MS,
      runningThresholdMs: 90_000,
    });
    const report = detectStalledAgents(tree, {
      nowMs: NOW_MS + 600_000,
      backlogItems: [],
      allowedRoots: [path.dirname(fx.dbPath)], // even when the DB directory is allowed, statusSource guard skips tail reads
      reviewPoliciesByNodeId: {},
    });
    expect(report.totalNodes).toBe(6);
    expect(report.sessionId).toBe(ROOT_ID);
    expect(Array.isArray(report.findings)).toBe(true);
    expect(report.killedCount).toBe(1);
    // No tail-derived evidence should claim to have read the binary DB as JSONL.
    for (const finding of report.findings) {
      expect(finding.evidenceSummary).not.toContain("PLANNER_RESPONSE");
    }

    // Direct reader export also builds a tree base (used by unit callers).
    const built = buildOpencodeTree(
      ROOT_ID,
      fx.dbPath,
      { maxDepth: 6, maxNodes: 200, maxExcerptChars: 1024, nowMs: NOW_MS, runningThresholdMs: 90_000 },
      new Map(),
      [],
    );
    expect(built.sessionId).toBe(ROOT_ID);
    expect(built.index.size).toBe(6);
    expect(listOpencodeSessions({ opencodeDbPath: fx.dbPath, maxSessions: 2, nowMs: NOW_MS, runningThresholdMs: 90_000 }).length).toBe(2);
  });
});
