import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAgentProof, listAvailableSessions, loadSessionTree, serializeCompactNode } from "../src/proof-reader.ts";
import { sha256Hex } from "../src/security.ts";

const ROOT_ID = "10000000-0000-4000-8000-000000000001";
const SUB_ORCH_ID = "20000000-0000-4000-8000-000000000002";
const CHILD_A_ID = "30000000-0000-4000-8000-000000000003";
const CHILD_KILLED_ID = "40000000-0000-4000-8000-000000000004";
const CUSTOM_CHILD_ID = "50000000-0000-4000-8000-000000000005";

const tempDirs: string[] = [];

function makeSandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-proof-"));
  tempDirs.push(base);
  const brainRoot = path.join(base, "brain");
  const omaRoot = path.join(base, "oma-agents");
  const wsAgents = path.join(base, ".agents", "agents");
  const wsPlugins = path.join(base, ".agents", "plugins");
  fs.mkdirSync(brainRoot, { recursive: true });
  fs.mkdirSync(omaRoot, { recursive: true });
  fs.mkdirSync(wsAgents, { recursive: true });
  fs.mkdirSync(wsPlugins, { recursive: true });
  return { base, brainRoot, omaRoot, wsAgents, wsPlugins };
}

function writeTranscript(
  brainRoot: string,
  id: string,
  lines: string[],
  bom = false,
  crlf = false,
  mtimeMs?: number,
): string {
  const dir = path.join(brainRoot, id, ".system_generated", "logs");
  fs.mkdirSync(dir, { recursive: true });
  const sep = crlf ? "\r\n" : "\n";
  const body = (bom ? "\uFEFF" : "") + lines.join(sep) + sep;
  const p = path.join(dir, "transcript.jsonl");
  fs.writeFileSync(p, body, "utf8");
  if (mtimeMs !== undefined) {
    const dt = new Date(mtimeMs);
    fs.utimesSync(p, dt, dt);
  }
  return p;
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

describe("proof-reader", () => {
  test("builds Root -> Sub-Orchestrator -> Subagents tree with OMA badges, lineage, liveStatus, and SHA-256 proofs", () => {
    const sb = makeSandbox();
    const nowMs = Date.parse("2026-12-19T12:00:00.000Z");

    fs.writeFileSync(
      path.join(sb.omaRoot, "qa-reviewer.md"),
      "---\nname: qa-reviewer\ndescription: Audits security and code health\n---\nBody\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(sb.wsAgents, "custom-ws.md"),
      "---\nname: custom-ws\ndescription: Workspace agent\n---\n",
      "utf8",
    );

    const secretToken = `ghp_${"Z".repeat(26)}`;
    const rootInvokeLine = JSON.stringify({
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-19T11:58:00Z",
      model: "gemini-3-pro",
      tool_calls: [
        {
          name: "define_subagent",
          args: { Name: '"sub-dev-orch"', Description: '"Runs dev loop"' },
        },
        {
          name: "invoke_subagent",
          args: {
            TypeName: '"sub-dev-orch"',
            Role: '"PR #1 Dev Orchestrator"',
            Model: '"pro"',
            Prompt: `"Use token ${secretToken} carefully"`,
          },
        },
      ],
    });
    const rootLines = [
      rootInvokeLine,
      // Malformed GENERIC mentioning marker must NOT consume pendingInvokes[0]!
      JSON.stringify({
        type: "GENERIC",
        created_at: "2026-12-19T11:58:02Z",
        content: "Quoted note: Created the following subagent: {not valid json",
      }),
      // Prose-quoted VALID creation JSON mid-sentence must NOT shift pendingInvokes[0]!
      JSON.stringify({
        type: "GENERIC",
        created_at: "2026-12-19T11:58:03Z",
        content: `Example log line was: Created the following subagent: {"conversationId":"99999999-0000-4000-8000-000000000099","workspaceUris":[]}`,
      }),
      JSON.stringify({
        type: "GENERIC",
        created_at: "2026-12-19T11:58:05Z",
        content: `Created the following subagent: {"conversationId":"${SUB_ORCH_ID}","workspaceUris":["file:///C:/repo"]}`,
      }),
      "{not valid json",
    ];
    writeTranscript(sb.brainRoot, ROOT_ID, rootLines, true, true, nowMs - 10_000);

    const subLines = [
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-19T11:58:10Z",
        model: "gemini-3-flash",
        tool_calls: [
          { name: "invoke_subagent", args: { TypeName: '"qa-reviewer"', Role: '"Security QA"' } },
        ],
      }),
      JSON.stringify({
        type: "GENERIC",
        created_at: "2026-12-19T11:58:12Z",
        content: `Created the following subagent: {"conversationId":"${CHILD_A_ID}","workspaceUris":[]}`,
      }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-19T11:58:20Z",
        tool_calls: [
          { name: "invoke_subagent", args: { TypeName: '"custom-ws"', Role: '"Disposable Worker"' } },
        ],
      }),
      JSON.stringify({
        type: "GENERIC",
        created_at: "2026-12-19T11:58:22Z",
        content: `Created the following subagent: {"conversationId":"${CHILD_KILLED_ID}","workspaceUris":[]}`,
      }),
      // Uppercase UUID kill target tests case-insensitive lookup!
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-19T11:58:30Z",
        tool_calls: [
          {
            name: "manage_subagents",
            args: { Action: '"kill"', ConversationIds: JSON.stringify([CHILD_KILLED_ID.toUpperCase()]) },
          },
        ],
      }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-19T11:58:35Z",
        tool_calls: [
          { name: "invoke_subagent", args: { TypeName: '"ghost-unregistered"', Role: '"Unregistered Bot"' } },
        ],
      }),
      JSON.stringify({
        type: "GENERIC",
        created_at: "2026-12-19T11:58:36Z",
        content: `Created the following subagent: {"conversationId":"${CUSTOM_CHILD_ID}","workspaceUris":[]}`,
      }),
    ];
    writeTranscript(sb.brainRoot, SUB_ORCH_ID, subLines, false, false, nowMs - 20_000);
    writeTranscript(
      sb.brainRoot,
      CHILD_A_ID,
      [JSON.stringify({ type: "PLANNER_RESPONSE", created_at: "2026-12-19T11:55:00Z", model: "gemini-3-pro" })],
      false,
      false,
      nowMs - 300_000,
    );
    writeTranscript(
      sb.brainRoot,
      CHILD_KILLED_ID,
      [JSON.stringify({ type: "PLANNER_RESPONSE", created_at: "2026-12-19T11:58:25Z" })],
      false,
      false,
      nowMs - 5_000,
    );
    writeTranscript(sb.brainRoot, CUSTOM_CHILD_ID, [], false, false, nowMs - 300_000);

    const tree = loadSessionTree(ROOT_ID, {
      brainRoot: sb.brainRoot,
      omaAgentsRoot: sb.omaRoot,
      workspaceAgentsRoot: sb.wsAgents,
      workspacePluginsRoot: sb.wsPlugins,
      nowMs,
      runningThresholdMs: 90_000,
    });

    expect(tree.stats.nodeCount).toBe(5);
    expect(tree.stats.orchestratorCount).toBe(1);
    expect(tree.stats.subOrchestratorCount).toBe(1);
    expect(tree.stats.subagentCount).toBe(3);
    expect(tree.stats.runningCount).toBe(2);
    expect(tree.stats.idleCount).toBe(2);
    expect(tree.stats.killedCount).toBe(1);

    const subOrch = tree.index.get(SUB_ORCH_ID)!;
    expect(subOrch.kind).toBe("sub-orchestrator");
    expect(subOrch.liveStatus).toBe("running");
    expect(subOrch.omaProof.status).toBe("custom-defined");
    expect(subOrch.omaProof.definedAtLine).toBe(1);
    expect(subOrch.proof.invocationProof?.rawExcerptRedacted).not.toContain(secretToken);
    expect(subOrch.proof.invocationProof?.rawExcerptRedacted).toContain("[REDACTED:GITHUB_TOKEN]");
    expect(subOrch.proof.invocationProof?.sha256ExcerptHash).toBe(sha256Hex(Buffer.from(rootInvokeLine, "utf8")));
    expect(subOrch.proof.invocationProof?.byteOffset).toBe(3);

    const qaChild = tree.index.get(CHILD_A_ID)!;
    expect(qaChild.liveStatus).toBe("idle");
    expect(qaChild.statusSource).toBe("transcript-mtime");
    expect(qaChild.omaProof.status).toBe("oma-registered");
    expect(qaChild.parentLineage.map((p) => p.conversationId)).toEqual([ROOT_ID, SUB_ORCH_ID, CHILD_A_ID]);

    const killedChild = tree.index.get(CHILD_KILLED_ID)!;
    expect(killedChild.liveStatus).toBe("killed");
    expect(killedChild.statusSource).toBe("kill-proof");
    expect(killedChild.omaProof.status).toBe("workspace-registered");

    expect(tree.compliance.compliant).toBe(false);
    expect(tree.compliance.unregisteredCount).toBe(1);
    expect(getAgentProof(tree, CHILD_A_ID)?.conversationId).toBe(CHILD_A_ID);
    expect(tree.warnings.some((w) => w.code === "MALFORMED_LINE")).toBe(true);
    expect(tree.warnings.some((w) => w.code === "MALFORMED_SUBAGENT_RESULT")).toBe(false);
    expect(tree.index.has("99999999-0000-4000-8000-000000000099")).toBe(false);
    expect(serializeCompactNode(tree.root).warningCount).toBeGreaterThan(0);

    const sessions = listAvailableSessions({ brainRoot: sb.brainRoot, nowMs, runningThresholdMs: 90_000 });
    expect(sessions[0]?.sessionId).toBe(ROOT_ID);
    expect(sessions[0]?.hasChildren).toBe(true);
    expect(sessions[0]?.childCount).toBe(1);
    expect(sessions[0]?.isLikelySubagent).toBe(false);
    expect(sessions.find((s) => s.sessionId === CHILD_A_ID)?.isLikelySubagent).toBe(true);
  });

  test("preserves mtime liveStatus on FILE_TOO_LARGE transcripts", () => {
    const sb = makeSandbox();
    const nowMs = Date.parse("2026-12-19T12:00:00.000Z");
    writeTranscript(
      sb.brainRoot,
      ROOT_ID,
      [JSON.stringify({ type: "PLANNER_RESPONSE", content: "x".repeat(500) })],
      false,
      false,
      nowMs - 10_000,
    );
    const tree = loadSessionTree(ROOT_ID, {
      brainRoot: sb.brainRoot,
      omaAgentsRoot: sb.omaRoot,
      maxFileBytes: 100,
      nowMs,
      runningThresholdMs: 90_000,
    });
    expect(tree.root.status).toBe("active");
    expect(tree.root.liveStatus).toBe("running");
    expect(tree.root.statusSource).toBe("transcript-mtime");
    expect(tree.warnings.some((w) => w.code === "FILE_TOO_LARGE")).toBe(true);
    const compact = serializeCompactNode(tree.root);
    expect(compact.warningCodes).toContain("FILE_TOO_LARGE");
  });

  test("guards against cycles and maxDepth", () => {
    const sb = makeSandbox();
    const idA = "aaaaaaaa-0000-4000-8000-000000000001";
    const idB = "bbbbbbbb-0000-4000-8000-000000000002";
    writeTranscript(sb.brainRoot, idA, [
      JSON.stringify({ type: "PLANNER_RESPONSE", tool_calls: [{ name: "invoke_subagent", args: { TypeName: '"bot"' } }] }),
      JSON.stringify({ type: "GENERIC", content: `Created the following subagent: {"conversationId":"${idB}","workspaceUris":[]}` }),
    ]);
    writeTranscript(sb.brainRoot, idB, [
      JSON.stringify({ type: "PLANNER_RESPONSE", tool_calls: [{ name: "invoke_subagent", args: { TypeName: '"bot"' } }] }),
      JSON.stringify({ type: "GENERIC", content: `Created the following subagent: {"conversationId":"${idA}","workspaceUris":[]}` }),
    ]);

    const cycleTree = loadSessionTree(idA, { brainRoot: sb.brainRoot, omaAgentsRoot: sb.omaRoot });
    expect(cycleTree.stats.nodeCount).toBe(2);
    expect(cycleTree.warnings.some((w) => w.code === "CYCLE_DETECTED")).toBe(true);

    const depthTree = loadSessionTree(idA, { brainRoot: sb.brainRoot, omaAgentsRoot: sb.omaRoot, maxDepth: 0 });
    expect(depthTree.stats.nodeCount).toBe(1);
    expect(depthTree.stats.truncatedByLimits).toBe(true);
    expect(depthTree.warnings.some((w) => w.code === "MAX_DEPTH_REACHED")).toBe(true);
  });
});
