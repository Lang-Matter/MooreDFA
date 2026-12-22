import { describe, expect, test } from "bun:test";
import { parseTargetInput, resolveRecipient } from "../src/recipient-resolver.ts";
import type { AgentNode, ParentLineageEntry, SessionTreeResult } from "../src/types.ts";

const ROOT_ID = "10000000-0000-4000-8000-000000000001";
const DEV_ORCH_ID = "20000000-0000-4000-8000-000000000002";
const QA_1_ID = "31111111-0000-4000-8000-000000000003";
const QA_2_ID = "32222222-0000-4000-8000-000000000004";
const KILLED_ID = "44444444-0000-4000-8000-000000000005";
const LEAF_ID = "55555555-0000-4000-8000-000000000006";
const LEAF_B_ID = "66666666-0000-4000-8000-000000000007";

function makeNode(params: {
  id: string;
  parentId?: string;
  kind: AgentNode["kind"];
  typeName: string;
  role: string;
  liveStatus: AgentNode["liveStatus"];
  lineage: ParentLineageEntry[];
  children?: AgentNode[];
}): AgentNode {
  const status = params.liveStatus === "killed" ? "killed" : "active";
  return {
    conversationId: params.id,
    ...(params.parentId ? { parentConversationId: params.parentId } : {}),
    parentLineage: params.lineage,
    kind: params.kind,
    status,
    liveStatus: params.liveStatus,
    statusSource: params.liveStatus === "killed" ? "kill-proof" : "transcript-mtime",
    typeName: params.typeName,
    role: params.role,
    workspaceUris: [],
    omaProof: { typeName: params.typeName, status: "oma-registered" },
    proof: {
      conversationId: params.id,
      ...(params.parentId ? { parentConversationId: params.parentId } : {}),
      parentLineage: params.lineage,
      kind: params.kind,
      status,
      liveStatus: params.liveStatus,
      statusSource: params.liveStatus === "killed" ? "kill-proof" : "transcript-mtime",
      typeName: params.typeName,
      role: params.role,
      workspaceUris: [],
      transcriptPath: `/tmp/${params.id}.jsonl`,
      transcriptUri: `file:///tmp/${params.id}.jsonl`,
      lineCount: 1,
      depth: params.lineage.length - 1,
      omaProof: { typeName: params.typeName, status: "oma-registered" },
      warnings: [],
    },
    children: params.children ?? [],
  };
}

function makeFixtureTree(): SessionTreeResult {
  const rootLin: ParentLineageEntry[] = [
    { conversationId: ROOT_ID, kind: "orchestrator", typeName: "orchestrator", role: "Root Orchestrator" },
  ];
  const devLin: ParentLineageEntry[] = [
    ...rootLin,
    { conversationId: DEV_ORCH_ID, kind: "sub-orchestrator", typeName: "dev-orchestrator", role: "PR #1 Dev Orchestrator" },
  ];
  const qa1Lin: ParentLineageEntry[] = [
    ...devLin,
    { conversationId: QA_1_ID, kind: "sub-orchestrator", typeName: "qa-reviewer", role: "Security QA" },
  ];
  const leaf = makeNode({
    id: LEAF_ID,
    parentId: QA_1_ID,
    kind: "subagent",
    typeName: "debug-investigator",
    role: "Deep Leaf Debugger",
    liveStatus: "running",
    lineage: [...qa1Lin, { conversationId: LEAF_ID, kind: "subagent", typeName: "debug-investigator", role: "Deep Leaf Debugger" }],
  });
  const qa2Lin: ParentLineageEntry[] = [
    ...devLin,
    { conversationId: QA_2_ID, kind: "sub-orchestrator", typeName: "qa-reviewer", role: "Accessibility QA" },
  ];
  const leafB = makeNode({
    id: LEAF_B_ID,
    parentId: QA_2_ID,
    kind: "subagent",
    typeName: "backend-engineer",
    role: "Cousin Worker B",
    liveStatus: "running",
    lineage: [...qa2Lin, { conversationId: LEAF_B_ID, kind: "subagent", typeName: "backend-engineer", role: "Cousin Worker B" }],
  });
  const qa1 = makeNode({
    id: QA_1_ID,
    parentId: DEV_ORCH_ID,
    kind: "sub-orchestrator",
    typeName: "qa-reviewer",
    role: "Security QA",
    liveStatus: "running",
    lineage: qa1Lin,
    children: [leaf],
  });
  const qa2 = makeNode({
    id: QA_2_ID,
    parentId: DEV_ORCH_ID,
    kind: "sub-orchestrator",
    typeName: "qa-reviewer",
    role: "Accessibility QA",
    liveStatus: "idle",
    lineage: qa2Lin,
    children: [leafB],
  });
  const killed = makeNode({
    id: KILLED_ID,
    parentId: DEV_ORCH_ID,
    kind: "subagent",
    typeName: "debug-investigator",
    role: "Old Debugger",
    liveStatus: "killed",
    lineage: [...devLin, { conversationId: KILLED_ID, kind: "subagent", typeName: "debug-investigator", role: "Old Debugger" }],
  });
  const devOrch = makeNode({
    id: DEV_ORCH_ID,
    parentId: ROOT_ID,
    kind: "sub-orchestrator",
    typeName: "dev-orchestrator",
    role: "PR #1 Dev Orchestrator",
    liveStatus: "running",
    lineage: devLin,
    children: [qa1, qa2, killed],
  });
  const root = makeNode({
    id: ROOT_ID,
    kind: "orchestrator",
    typeName: "orchestrator",
    role: "Root Orchestrator",
    liveStatus: "running",
    lineage: rootLin,
    children: [devOrch],
  });
  const index = new Map<string, AgentNode>([
    [ROOT_ID, root],
    [DEV_ORCH_ID, devOrch],
    [QA_1_ID, qa1],
    [QA_2_ID, qa2],
    [KILLED_ID, killed],
    [LEAF_ID, leaf],
    [LEAF_B_ID, leafB],
  ]);

  return {
    sessionId: ROOT_ID,
    root,
    index,
    teams: [],
    warnings: [],
    stats: {
      nodeCount: 6,
      orchestratorCount: 1,
      subOrchestratorCount: 2,
      subagentCount: 3,
      runningCount: 4,
      idleCount: 1,
      killedCount: 1,
      maxDepthReached: 3,
      truncatedByLimits: false,
    },
    compliance: {
      compliant: true,
      totalNodes: 6,
      ownedAgentCount: 5,
      registeredOmaCount: 5,
      workspaceRegisteredCount: 0,
      pluginRegisteredCount: 0,
      customDefinedCount: 0,
      unregisteredCount: 0,
      unregisteredNodes: [],
      customDefinedNodes: [],
      warnings: [],
    },
    registrySize: 10,
    loadedAt: "2026-12-19T12:00:00Z",
  };
}

describe("recipient-resolver", () => {
  test("parses CRLF slash commands, brackets, and handles plain unbracketed prose cleanly", () => {
    const p1 = parseTargetInput("/oma-orchestration\r\n[PR #1 Dev Orchestrator]\r\nfix CSP");
    expect(p1.command).toBe("/oma-orchestration");
    expect(p1.token).toBe("PR #1 Dev Orchestrator");
    expect(p1.delimiter).toBe("[]");
    expect(p1.body).toBe("fix CSP");

    const p2 = parseTargetInput("/reply-agent {Security QA} recheck tests");
    expect(p2.command).toBe("/reply-agent");
    expect(p2.token).toBe("Security QA");
    expect(p2.delimiter).toBe("{}");
    expect(p2.body).toBe("recheck tests");

    const p3 = parseTargetInput(`[${QA_1_ID}] ping`);
    expect(p3.token).toBe(QA_1_ID);
    expect(p3.body).toBe("ping");

    const p4 = parseTargetInput("/reply-agent [unclosed message");
    expect(p4.token).toBeUndefined();
    expect(p4.warnings.length).toBeGreaterThan(0);

    const tree = makeFixtureTree();
    const prose = resolveRecipient("please summarize the open pull requests", tree, ROOT_ID);
    expect(prose.ok).toBe(true);
    expect(prose.status).toBe("general");
    expect(prose.deliveryMode).toBe("general_session");
  });

  test("resolves direct send_message, depth>=3 relayHopConversationId, self-target guard, live preference, and spawn_new sanitization", () => {
    const tree = makeFixtureTree();

    // 1. Parent -> Child: direct send_message
    const direct = resolveRecipient("/oma-orchestration [PR #1 Dev Orchestrator] run verify", tree, ROOT_ID);
    expect(direct.ok).toBe(true);
    expect(direct.deliveryMode).toBe("send_message");
    expect(direct.match?.conversationId).toBe(DEV_ORCH_ID);

    // 2. Child -> Parent: bidirectional direct send_message
    const childToParent = resolveRecipient("/reply-agent {Security QA} done", tree, LEAF_ID);
    expect(childToParent.ok).toBe(true);
    expect(childToParent.deliveryMode).toBe("send_message");
    expect(childToParent.match?.conversationId).toBe(QA_1_ID);

    // 3. Grandchild -> Grandparent (depth gap >= 2): 1 hop up to caller parent, NO sibling wording
    const escalate = resolveRecipient("/reply-agent {PR #1 Dev Orchestrator} need approval", tree, LEAF_ID);
    expect(escalate.ok).toBe(true);
    expect(escalate.deliveryMode).toBe("parent_relay");
    expect(escalate.relayHopConversationId).toBe(QA_1_ID);
    expect(escalate.warnings.some((w) => /sibling|cousin/i.test(w))).toBe(false);

    // 4. Direct siblings (QA_1 -> QA_2): relay via shared parent DEV_ORCH_ID
    const sibling = resolveRecipient("/reply-agent {Accessibility QA} sync", tree, QA_1_ID);
    expect(sibling.ok).toBe(true);
    expect(sibling.deliveryMode).toBe("parent_relay");
    expect(sibling.relayHopConversationId).toBe(DEV_ORCH_ID);
    expect(sibling.lcaConversationId).toBe(DEV_ORCH_ID);
    expect(sibling.warnings.some((w) => /direct sibling/i.test(w))).toBe(true);

    // 5a. Deep cousin Leaf A -> Leaf B: 1 hop up to QA_1_ID (not skipping straight to DEV_ORCH_ID!)
    const deepCousin = resolveRecipient("/reply-agent {Cousin Worker B} share schema", tree, LEAF_ID);
    expect(deepCousin.ok).toBe(true);
    expect(deepCousin.deliveryMode).toBe("parent_relay");
    expect(deepCousin.relayHopConversationId).toBe(QA_1_ID);
    expect(deepCousin.relayParentConversationId).toBe(QA_2_ID);
    expect(deepCousin.lcaConversationId).toBe(DEV_ORCH_ID);

    // 5b. Nephew -> Uncle (Leaf A -> QA_2): 1 hop up to QA_1_ID toward LCA DEV_ORCH_ID
    const nephewUncle = resolveRecipient("/reply-agent {Accessibility QA} heads up", tree, LEAF_ID);
    expect(nephewUncle.ok).toBe(true);
    expect(nephewUncle.relayHopConversationId).toBe(QA_1_ID);
    expect(nephewUncle.lcaConversationId).toBe(DEV_ORCH_ID);

    // Depth 3 target called from ROOT_ID -> next hop is DEV_ORCH_ID, immediate parent is QA_1_ID!
    const deepRelay = resolveRecipient("/reply-agent {Deep Leaf Debugger} inspect trace", tree, ROOT_ID);
    expect(deepRelay.ok).toBe(true);
    expect(deepRelay.deliveryMode).toBe("parent_relay");
    expect(deepRelay.relayParentConversationId).toBe(QA_1_ID);
    expect(deepRelay.relayHopConversationId).toBe(DEV_ORCH_ID);
    expect(deepRelay.warnings.some((w) => /sibling|cousin/i.test(w))).toBe(false);

    // Single live debug-investigator preferred over killed sibling!
    const livePref = resolveRecipient("/reply-agent [debug-investigator] wake", tree, QA_1_ID);
    expect(livePref.ok).toBe(true);
    expect(livePref.match?.conversationId).toBe(LEAF_ID);
    expect(livePref.warnings.some((w) => /killed sibling/i.test(w))).toBe(true);

    // Self-target guard
    const self = resolveRecipient(`/reply-agent [${DEV_ORCH_ID}] ping self`, tree, DEV_ORCH_ID);
    expect(self.deliveryMode).toBe("general_session");
    expect(self.warnings.some((w) => /self-target/i.test(w))).toBe(true);

    // Uncle -> Nephew (QA_2 -> LEAF_ID): caller is direct child of LCA DEV_ORCH_ID -> hop is DEV_ORCH_ID
    const uncleNephew = resolveRecipient("/reply-agent {Deep Leaf Debugger} share diff", tree, QA_2_ID);
    expect(uncleNephew.ok).toBe(true);
    expect(uncleNephew.deliveryMode).toBe("parent_relay");
    expect(uncleNephew.relayParentConversationId).toBe(QA_1_ID);
    expect(uncleNephew.relayHopConversationId).toBe(DEV_ORCH_ID);
    expect(uncleNephew.lcaConversationId).toBe(DEV_ORCH_ID);
    expect(uncleNephew.routingInstruction).toContain("cross-branch LCA");

    // Spawn-new strips control chars and caps role length
    const spawn = resolveRecipient(
      `/oma-orchestration [spawn-new: Sec\x00Lead ${"X".repeat(200)}] audit`,
      tree,
      ROOT_ID,
    );
    expect(spawn.ok).toBe(true);
    expect(spawn.deliveryMode).toBe("spawn_new_sub_orchestrator");
    expect(spawn.newOrchestratorRole!.length).toBeLessThanOrEqual(120);
    expect(spawn.newOrchestratorRole).not.toContain("\x00");
  });

  test("returns ambiguous with active-first candidates, warns on killed, and fails closed on bracketed not_found", () => {
    const tree = makeFixtureTree();

    const amb = resolveRecipient("/reply-agent {qa-reviewer} check everything", tree, DEV_ORCH_ID);
    expect(amb.ok).toBe(false);
    expect(amb.status).toBe("ambiguous");
    expect(amb.candidates.length).toBe(2);
    expect(amb.candidates[0]?.conversationId).toBe(QA_1_ID);

    const killed = resolveRecipient("/reply-agent [Old Debugger] wake up", tree, DEV_ORCH_ID);
    expect(killed.ok).toBe(true);
    expect(killed.match?.liveStatus).toBe("killed");
    expect(killed.warnings.some((w) => /killed/i.test(w))).toBe(true);

    const miss = resolveRecipient("/reply-agent [nonexistent-agent] hi", tree, ROOT_ID);
    expect(miss.ok).toBe(false);
    expect(miss.status).toBe("not_found");
    expect(miss.routingInstruction).toContain("Do NOT misroute");
  });

  test("warns on killed intermediate relay nodes for ancestor->descendant, depth-4 cousins, and unknown caller", () => {
    const baseTree = makeFixtureTree();
    const qa1Node = baseTree.index.get(QA_1_ID)!;
    const qa1Killed: AgentNode = { ...qa1Node, status: "killed", liveStatus: "killed", statusSource: "kill-proof" };

    // Add depth-4 leaves under LEAF_ID and LEAF_B_ID
    const L4A_ID = "77777777-0000-4000-8000-000000000008";
    const L4B_ID = "88888888-0000-4000-8000-000000000009";
    const leafA = baseTree.index.get(LEAF_ID)!;
    const leafB = baseTree.index.get(LEAF_B_ID)!;
    const l4a = makeNode({
      id: L4A_ID,
      parentId: LEAF_ID,
      kind: "subagent",
      typeName: "frontend-engineer",
      role: "Leaf 4A",
      liveStatus: "running",
      lineage: [...leafA.parentLineage, { conversationId: L4A_ID, kind: "subagent", typeName: "frontend-engineer", role: "Leaf 4A" }],
    });
    const l4b = makeNode({
      id: L4B_ID,
      parentId: LEAF_B_ID,
      kind: "subagent",
      typeName: "backend-engineer",
      role: "Leaf 4B",
      liveStatus: "running",
      lineage: [...leafB.parentLineage, { conversationId: L4B_ID, kind: "subagent", typeName: "backend-engineer", role: "Leaf 4B" }],
    });

    const deadRelayIndex = new Map(baseTree.index);
    deadRelayIndex.set(QA_1_ID, qa1Killed);
    deadRelayIndex.set(L4A_ID, l4a);
    deadRelayIndex.set(L4B_ID, l4b);
    const deadTree: SessionTreeResult = { ...baseTree, index: deadRelayIndex };

    // ROOT -> L3A (Deep Leaf Debugger) with killed QA1
    const rootToL3 = resolveRecipient("/reply-agent [Deep Leaf Debugger] check", deadTree, ROOT_ID);
    expect(rootToL3.ok).toBe(true);
    expect(rootToL3.deliveryMode).toBe("parent_relay");
    expect(rootToL3.warnings.some((w) => /Dead intermediate relay node 'Security QA'/.test(w))).toBe(true);

    // Depth-4 cousins L4A -> L4B with killed QA1 on upward leg
    const cousinL4 = resolveRecipient("/reply-agent [Leaf 4B] sync", deadTree, L4A_ID);
    expect(cousinL4.ok).toBe(true);
    expect(cousinL4.deliveryMode).toBe("parent_relay");
    expect(cousinL4.warnings.some((w) => /Dead intermediate relay node 'Security QA'/.test(w))).toBe(true);

    // Unknown caller -> Deep Leaf Debugger warns on killed direct parent QA1
    const unknownCaller = resolveRecipient(
      "/reply-agent [Deep Leaf Debugger] ping",
      deadTree,
      "99999999-0000-4000-8000-000000000099",
    );
    expect(unknownCaller.ok).toBe(true);
    expect(unknownCaller.warnings.some((w) => /Dead intermediate relay node 'Security QA'/.test(w))).toBe(true);

    // Unknown caller -> Deep Leaf Debugger also catches killed grandparent DEV_ORCH_ID (parentLineage.slice(0, -1))
    const devNode = baseTree.index.get(DEV_ORCH_ID)!;
    const deadGrandparentIdx = new Map(baseTree.index);
    deadGrandparentIdx.set(DEV_ORCH_ID, { ...devNode, status: "killed", liveStatus: "killed", statusSource: "kill-proof" });
    const deadGrandparentTree: SessionTreeResult = { ...baseTree, index: deadGrandparentIdx };
    const unknownGrandparent = resolveRecipient(
      "/reply-agent [Deep Leaf Debugger] ping",
      deadGrandparentTree,
      "99999999-0000-4000-8000-000000000099",
    );
    expect(unknownGrandparent.ok).toBe(true);
    expect(unknownGrandparent.warnings.some((w) => /Dead intermediate relay node 'PR #1 Dev Orchestrator'/.test(w))).toBe(true);
  });
});
