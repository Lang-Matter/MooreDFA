import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const GUI_DIR = path.join(ROOT, "gui");
const PROPS = {
  sessionId: "ses_test",
  placement: "side",
  width: 420,
  height: 800,
  active: true,
  directory: "C:\\work",
};
const BRIDGE_JSON = JSON.stringify({
  schemaVersion: 1,
  service: "orchestrator-backlog-panel",
  host: "127.0.0.1",
  port: 41735,
  url: "http://127.0.0.1:41735",
  bootstrapUrl: "http://127.0.0.1:41735/?token=tok-1",
  token: "tok-1",
  updatedAt: "2026-12-20T10:00:00.000Z",
});
const ROTATED_BRIDGE_JSON = JSON.stringify({
  schemaVersion: 1,
  service: "orchestrator-backlog-panel",
  host: "127.0.0.1",
  port: 41736,
  url: "http://127.0.0.1:41736",
  bootstrapUrl: "http://127.0.0.1:41736/?token=tok-2",
  token: "tok-2",
  updatedAt: "2026-12-20T10:01:00.000Z",
});

const SAMPLE_PANEL = {
  view: "agents",
  defaultTab: "orchestrators",
  panelUrl: "http://127.0.0.1:41735/?token=tok-1",
  panelBaseUrl: "http://127.0.0.1:41735",
  sessions: [{ id: "ses_test", title: "Test session" }],
  activeSessionId: "ses_test",
  tree: {
    sessionId: "ses_test",
    root: {
      conversationId: "root-conv-0001",
      kind: "orchestrator",
      status: "idle",
      liveStatus: "idle",
      statusSource: "transcript",
      typeName: "orchestrator",
      role: "Lead Orchestrator",
      resolvedModel: "provider/model-x",
      createdAt: "2026-12-20T10:00:00.000Z",
      lastSeenAt: "2026-12-20T10:05:00.000Z",
      transcriptUri: "file:///transcripts/root.jsonl",
      lineCount: 42,
      omaProof: { present: true },
      hasKillProof: false,
      hasInvocationProof: true,
      warningCount: 1,
      warningCodes: ["WARN_DEPTH"],
      excerptPreview: "Root excerpt preview",
      children: [
        {
          conversationId: "child-conv-0002",
          parentConversationId: "root-conv-0001",
          kind: "subagent",
          status: "running",
          liveStatus: "running",
          statusSource: "transcript",
          typeName: "worker",
          role: "Worker Subagent",
          resolvedModel: "provider/model-y",
          createdAt: "2026-12-20T10:01:00.000Z",
          lastSeenAt: "2026-12-20T10:06:00.000Z",
          transcriptUri: "file:///transcripts/child.jsonl",
          omaProof: null,
          hasKillProof: true,
          hasInvocationProof: false,
          warningCount: 0,
          warningCodes: [],
          excerptPreview: "Child excerpt",
          children: [],
        },
        {
          conversationId: "killed-conv-0003",
          parentConversationId: "root-conv-0001",
          kind: "subagent",
          status: "killed",
          liveStatus: "killed",
          statusSource: "transcript",
          typeName: "worker",
          role: "Killed Subagent",
          children: [],
        },
      ],
    },
    stats: {
      nodeCount: 3,
      orchestratorCount: 1,
      subOrchestratorCount: 0,
      subagentCount: 2,
      runningCount: 1,
      idleCount: 1,
      killedCount: 1,
      maxDepthReached: 1,
      truncatedByLimits: false,
    },
    warnings: [],
  },
  stallSummary: {
    stalledCount: 1,
    autoRecoverableCount: 1,
    humanGateCount: 0,
    waitingOnChildrenCount: 1,
    stalledByNodeId: {
      "child-conv-0002": {
        severity: "high",
        autoRecoverable: true,
        codes: ["SILENT_SUBAGENT", "TRUNCATION_BURST"],
        headline: "Running subagent has produced no output",
      },
    },
  },
  reviewSummaryByScopeId: {
    "root-conv-0001": {
      scopeType: "session",
      preset: "trinity-8-12",
      hasOwnOverride: true,
      enabled: true,
      minRounds: 2,
      currentRound: 1,
      maxIterations: 12,
      allowSpawnSubagents: true,
      maxChildSubagents: 8,
      handoffRule: "auto",
    },
    "child-conv-0002": {
      scopeType: "subagent",
      preset: "fast-3-pass",
      hasOwnOverride: false,
      enabled: true,
      minRounds: 0,
      currentRound: 0,
      maxIterations: 3,
      allowSpawnSubagents: false,
      maxChildSubagents: 0,
      handoffRule: "deny",
    },
  },
  backlogCount: 2,
  backlogItems: [
    {
      id: "bl-1",
      kind: "prompt",
      title: "Ship native panel",
      body: "Full backlog body for the prompt item.",
      status: "draft",
      tags: ["gui", "rune"],
      order: 1,
      dispatchMode: "spawn-new-orchestrator",
      recipient: { mode: "general" },
      createdAt: "2026-12-19T09:00:00.000Z",
      updatedAt: "2026-12-20T09:30:00.000Z",
    },
    {
      id: "bl-2",
      kind: "note",
      title: "Follow up on stall watcher",
      body: "Note body content.",
      status: "held",
      tags: ["rune"],
      order: 2,
      dispatchMode: "existing",
      recipient: {
        mode: "target",
        syntaxToken: "[Worker]",
        role: "worker",
        typeName: "worker",
        conversationId: "child-conv-0002",
      },
      createdAt: "2026-12-19T08:00:00.000Z",
      updatedAt: "2026-12-19T08:00:00.000Z",
    },
  ],
};

const SAMPLE_REVIEW = {
  sessionId: "ses_test",
  presets: {
    "fast-3-pass": { ralphLoop: { minRounds: 0, maxIterations: 3 } },
    "trinity-8-12": { ralphLoop: { minRounds: 2, maxIterations: 12 } },
    "frontier-11-15": { ralphLoop: { minRounds: 2, maxIterations: 15 } },
  },
  defaults: {
    enabled: true,
    ralphLoop: {
      enabled: true,
      minRounds: 1,
      currentRound: 0,
      maxIterations: 8,
      requireUnanimousPass: false,
    },
    qaPipeline: {
      preset: "trinity-8-12",
      reviewers: ["qa-reviewer", "architecture-reviewer"],
      allowedModels: ["inherit-session"],
      requireInlinePrReviews: true,
      requireVisualGate: false,
      requireTestsGreen: true,
      requireDesignerOnDevTeam: false,
      requireFrontendOnDevTeam: false,
    },
    gates: {
      failClosed: true,
      closeReopenLastCatch: true,
      minPassingScore: 8,
      goldenUiFreeze: false,
      autoSpawnStallDebugger: true,
    },
    spawnPolicy: {
      allowSpawnSubagents: true,
      allowSpawnSubOrchestrators: true,
      maxChildSubagents: 8,
      maxNestingDepth: 3,
      allowedAgentTypes: ["worker"],
      handoffRule: "auto",
      requirePolicyInheritance: true,
    },
    customProperties: {},
    notes: "",
  },
  scopes: {},
  effectiveByScopeId: {
    "root-conv-0001": {
      scopeType: "session",
      scopeId: "root-conv-0001",
      hasOwnOverride: true,
      ownOverrides: { ralphLoop: { minRounds: 2 } },
      effective: {
        enabled: true,
        ralphLoop: {
          enabled: true,
          minRounds: 2,
          currentRound: 1,
          maxIterations: 12,
          requireUnanimousPass: true,
        },
        qaPipeline: {
          preset: "trinity-8-12",
          reviewers: ["qa-reviewer"],
          allowedModels: ["inherit-session"],
          requireInlinePrReviews: true,
          requireVisualGate: false,
          requireTestsGreen: true,
          requireDesignerOnDevTeam: false,
          requireFrontendOnDevTeam: false,
        },
        gates: {
          failClosed: true,
          closeReopenLastCatch: true,
          minPassingScore: 8,
          goldenUiFreeze: false,
          autoSpawnStallDebugger: true,
        },
        spawnPolicy: {
          allowSpawnSubagents: true,
          allowSpawnSubOrchestrators: true,
          maxChildSubagents: 8,
          maxNestingDepth: 3,
          allowedAgentTypes: ["worker"],
          handoffRule: "auto",
          requirePolicyInheritance: true,
        },
        customProperties: { team: "core" },
        notes: "Root notes",
      },
      sources: { preset: "trinity-8-12", minRounds: "scope" },
    },
    "child-conv-0002": {
      scopeType: "subagent",
      scopeId: "child-conv-0002",
      hasOwnOverride: false,
      ownOverrides: {},
      effective: {
        enabled: true,
        ralphLoop: {
          enabled: true,
          minRounds: 0,
          currentRound: 0,
          maxIterations: 3,
          requireUnanimousPass: false,
        },
        qaPipeline: {
          preset: "fast-3-pass",
          reviewers: ["qa-reviewer"],
          allowedModels: ["inherit-session"],
          requireInlinePrReviews: false,
          requireVisualGate: false,
          requireTestsGreen: true,
          requireDesignerOnDevTeam: false,
          requireFrontendOnDevTeam: false,
        },
        gates: {
          failClosed: true,
          closeReopenLastCatch: true,
          minPassingScore: 8,
          goldenUiFreeze: false,
          autoSpawnStallDebugger: true,
        },
        spawnPolicy: {
          allowSpawnSubagents: false,
          allowSpawnSubOrchestrators: false,
          maxChildSubagents: 0,
          maxNestingDepth: 1,
          allowedAgentTypes: [],
          handoffRule: "deny",
          requirePolicyInheritance: true,
        },
        customProperties: {},
        notes: "",
      },
      sources: { preset: "default" },
    },
    "orphan-scope-9999": {
      scopeType: "session",
      scopeId: "orphan-scope-9999",
      hasOwnOverride: false,
      ownOverrides: {},
      effective: {
        enabled: true,
        ralphLoop: {
          enabled: true,
          minRounds: 1,
          currentRound: 0,
          maxIterations: 8,
          requireUnanimousPass: false,
        },
        qaPipeline: {
          preset: "trinity-8-12",
          reviewers: [],
          allowedModels: ["inherit-session"],
          requireInlinePrReviews: true,
          requireVisualGate: false,
          requireTestsGreen: true,
          requireDesignerOnDevTeam: false,
          requireFrontendOnDevTeam: false,
        },
        gates: {
          failClosed: true,
          closeReopenLastCatch: true,
          minPassingScore: 8,
          goldenUiFreeze: false,
          autoSpawnStallDebugger: true,
        },
        spawnPolicy: {
          allowSpawnSubagents: true,
          allowSpawnSubOrchestrators: true,
          maxChildSubagents: 8,
          maxNestingDepth: 3,
          allowedAgentTypes: [],
          handoffRule: "auto",
          requirePolicyInheritance: true,
        },
        customProperties: {},
        notes: "",
      },
      sources: { preset: "default" },
    },
  },
};

function collidingNode(
  conversationId: string,
  parentConversationId: string,
  role: string,
  live: string,
  children: any[] = []
) {
  return {
    conversationId,
    parentConversationId,
    kind: parentConversationId === "" ? "orchestrator" : "subagent",
    status: live,
    liveStatus: live,
    statusSource: "opencode-db",
    typeName: parentConversationId === "" ? "orchestrator" : "worker",
    role,
    children,
  };
}

// Mirrors the live defect session: same-batch sessions sharing the `ses_d69f`
// prefix, a nested root -> L1 -> L2 -> L3 -> L4 chain, and a mix of idle
// historical subagents plus one running subagent.
const COLLIDING_PANEL = {
  ...SAMPLE_PANEL,
  tree: {
    sessionId: "ses_test",
    root: collidingNode("ses_rootAAAAAAAA", "", "Root Orchestrator", "idle", [
      collidingNode("ses_d69fAAAA1111", "ses_rootAAAAAAAA", "Recursion depth test L1", "idle", [
        collidingNode("ses_d69fBBBB2222", "ses_d69fAAAA1111", "Recursion depth test L2", "idle", [
          collidingNode("ses_d69fCCCC3333", "ses_d69fBBBB2222", "Recursion depth test L3", "idle", [
            collidingNode("ses_d69fDDDD4444", "ses_d69fCCCC3333", "Recursion depth test L4", "idle", []),
          ]),
        ]),
      ]),
      collidingNode("ses_d69fEEEE5555", "ses_rootAAAAAAAA", "PR #9 reviewer", "idle", []),
      collidingNode("ses_d69fFFFF6666", "ses_rootAAAAAAAA", "Judge", "idle", []),
      collidingNode("ses_d69fHHHH8888", "ses_rootAAAAAAAA", "Earlier idle subagent", "idle", []),
      collidingNode("ses_d69fGGGG7777", "ses_rootAAAAAAAA", "pm-planner", "running", []),
    ]),
    stats: {
      nodeCount: 9,
      orchestratorCount: 1,
      subOrchestratorCount: 0,
      subagentCount: 8,
      runningCount: 1,
      idleCount: 8,
      killedCount: 0,
      maxDepthReached: 4,
      truncatedByLimits: false,
    },
    warnings: [],
  },
  stallSummary: {
    stalledCount: 0,
    autoRecoverableCount: 0,
    humanGateCount: 0,
    waitingOnChildrenCount: 0,
    stalledByNodeId: {},
  },
  reviewSummaryByScopeId: {},
};

function installTask() {
  (globalThis as any).task = {
    spawn(fn: any, ...args: any[]) {
      try {
        const result = fn(...args);
        if (result && typeof result.catch === "function") result.catch(() => {});
        return { cancel() {} };
      } catch {
        return { cancel() {} };
      }
    },
    wait: async () => 0,
    delay: () => ({ cancel() {} }),
    defer(fn: any, ...args: any[]) {
      return (this as any).spawn(fn, ...args);
    },
  };
}

function createUi() {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "hex") return (value: string) => value;
        if (prop === "each") {
          return (items: any[], _key: any, _version: any, build: (item: any, index: number) => any) =>
            items.map((item, index) => build(item, index));
        }
        return (props: any, ...children: any[]) => ({
          type: String(prop),
          props: props === undefined ? {} : props,
          children,
        });
      },
    }
  ) as any;
}

function loadCjs(file: string, stubs: Record<string, any> = {}) {
  const source = fs.readFileSync(path.join(GUI_DIR, file), "utf8");
  const module = { exports: {} as any };
  const requireStub = (id: string) => {
    if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id];
    throw new Error(`Unexpected require("${id}") from ${file}`);
  };
  const fn = new Function("require", "module", "exports", source);
  fn(requireStub, module, module.exports);
  return module.exports;
}

function loadGui() {
  const ui = createUi();
  const bridge = loadCjs("bridge.js");
  const format = loadCjs("format.js");
  const init = loadCjs("init.js", {
    "@opencode/plugin": { defineWindow: (fn: any) => ({ __fn: fn }) },
    "@opencode/ui": ui,
    "./bridge": bridge,
    "./format": format,
  });
  return { init, bridge, format, ui };
}

function createHarness(opts: {
  readBridge?: () => Promise<string | null>;
  fetchTool?: (req: any) => Promise<any>;
}) {
  const panels: any[] = [];
  const commands: any[] = [];
  const layoutCalls: any[] = [];
  const httpCalls: any[] = [];
  const external: string[] = [];
  const copied: string[] = [];
  const signals: any[] = [];
  let routed: any = { id: "ses_test" };
  let disposingCb: (() => void) | null = null;
  let routedCb: (() => void) | null = null;
  let focusCb: ((focused: boolean) => void) | null = null;
  let visibilityCb: ((visible: boolean) => void) | null = null;
  const services: Record<string, any> = {
    App: {
      ReadDataFileAsync: async (name: string) => {
        if (name !== "gui-bridge.json") return null;
        return opts.readBridge ? await opts.readBridge() : null;
      },
      PluginDataDir: () => "C:\\data\\orchestrator-backlog",
      VisibilityChanged: {
        Connect: (cb: (visible: boolean) => void) => {
          visibilityCb = cb;
          return {
            Connected: true,
            Disconnect() {
              if (visibilityCb === cb) visibilityCb = null;
            },
          };
        },
      },
    },
    Http: {
      FetchAsync: async (req: any) => {
        httpCalls.push(req);
        if (opts.fetchTool) return await opts.fetchTool(req);
        return { ok: false, status: 0, json: null, text: "", error: "offline" };
      },
    },
    System: {
      Now: () => Date.UTC(2026, 11, 20, 10, 5, 6),
      OpenExternal: (url: string) => external.push(url),
      CopyText: (text: string) => copied.push(text),
    },
    Layout: {
      TogglePanel: (...args: any[]) => layoutCalls.push(["TogglePanel", ...args]),
      OpenPanel: (...args: any[]) => layoutCalls.push(["OpenPanel", ...args]),
      ClosePanel: (...args: any[]) => layoutCalls.push(["ClosePanel", ...args]),
      PanelState: (...args: any[]) => {
        layoutCalls.push(["PanelState", ...args]);
        return "visible";
      },
    },
    Sessions: {
      Routed: () => routed,
      RoutedChanged: {
        Connect: (cb: () => void) => {
          routedCb = cb;
          return { Disconnect() {} };
        },
      },
    },
  };
  const ctx: any = {
    CreateSignal: () => {
      const signal = {
        v: 0,
        Fire() {
          this.v = this.v + 1;
        },
        Version() {
          return this.v;
        },
        Connect() {
          return { Disconnect() {} };
        },
        Once() {
          return { Disconnect() {} };
        },
        Wait: async () => {},
      };
      signals.push(signal);
      return signal;
    },
    GetService: (name: string) => services[name],
    AddPanel: (spec: any) => {
      panels.push(spec);
      return { Withdraw() {}, Refresh() {} };
    },
    AddCommand: (spec: any) => {
      commands.push(spec);
      return { Withdraw() {}, Refresh() {} };
    },
    Disposing: {
      Connect: (cb: () => void) => {
        disposingCb = cb;
        return { Disconnect() {} };
      },
    },
    FocusChanged: {
      Connect: (cb: (focused: boolean) => void) => {
        focusCb = cb;
        return {
          Connected: true,
          Disconnect() {
            if (focusCb === cb) focusCb = null;
          },
        };
      },
    },
  };
  return {
    ctx,
    panels,
    commands,
    layoutCalls,
    httpCalls,
    external,
    copied,
    signals,
    services,
    setRouted(id: string) {
      routed = { id };
    },
    triggerRoutedChanged() {
      if (routedCb) routedCb();
    },
    triggerFocus(focused: boolean) {
      if (focusCb) focusCb(focused);
    },
    triggerVisibility(visible: boolean) {
      if (visibilityCb) visibilityCb(visible);
    },
    dispose() {
      if (disposingCb) disposingCb();
    },
  };
}

const fakeView: any = {
  dark: false,
  reducedMotion: true,
  Memo: (_key: string, _version: any, build: () => any) => build(),
  Handler: (fn: any) => fn,
};

function flush() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function findNode(node: any, predicate: (n: any) => boolean): any | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (node.type && predicate(node)) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
  }
  return null;
}

function findByKey(tree: any, key: string) {
  return findNode(tree, (n) => n.props && typeof n.props === "object" && n.props.key === key);
}

/** The mock ui.text(content, props) stores the text in `props` and the options object in `children[0]`. */
function textProps(node: any): any {
  if (!node || !Array.isArray(node.children)) return {};
  return node.children.find((c: any) => c && typeof c === "object") || {};
}

function textPropsByKey(tree: any, key: string): any {
  const node = findNode(
    tree,
    (n) =>
      n.type === "text" &&
      Array.isArray(n.children) &&
      n.children.some((c: any) => c && typeof c === "object" && c.key === key)
  );
  return node ? textProps(node) : null;
}

function okResult(structuredContent: any) {
  return {
    ok: true,
    status: 200,
    json: {
      content: [{ type: "text", text: "ok" }],
      structuredContent,
    },
    text: "",
  };
}

function switchTab(tree: any, tabId: string) {
  const tabs = findNode(tree, (n) => n.type === "tabs");
  expect(tabs).not.toBeNull();
  expect(typeof tabs.props.onChange).toBe("function");
  tabs.props.onChange({ value: tabId });
}

function todayTime() {
  const d = new Date(Date.UTC(2026, 11, 20, 10, 5, 6));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

describe("gui/plugin.toml", () => {
  test("declares id, name, version, contract, capability, entry, and no stores", () => {
    const toml = fs.readFileSync(path.join(GUI_DIR, "plugin.toml"), "utf8");
    expect(toml).toContain('id = "orchestrator-backlog"');
    expect(toml).toContain('name = "Orchestrators & Backlog"');
    expect(toml).toContain('version = "1.0.0"');
    expect(toml).toContain('contract = "1.22"');
    expect(toml).toContain('capabilities = ["network"]');
    expect(toml).toContain('entry = "init.js"');
    expect(toml).toContain("description = ");
    expect(toml).not.toContain("[[stores]]");
  });

  test("gui JS files are CommonJS and contain no forbidden sinks or Node builtins", () => {
    for (const file of ["init.js", "bridge.js", "format.js"]) {
      const source = fs.readFileSync(path.join(GUI_DIR, file), "utf8");
      expect(source).not.toMatch(/^\s*import\s/m);
      expect(source).not.toMatch(/^\s*export\s/m);
      expect(source).not.toMatch(/require\(\s*["']node:/);
      expect(source).not.toContain("innerHTML");
      expect(source).not.toContain("eval(");
      expect(source).not.toContain("new Function");
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});

describe("gui/bridge.js", () => {
  const bridge = loadCjs("bridge.js");

  test("parseBridge validates discovery JSON and strips trailing slashes", () => {
    const parsed = bridge.parseBridge(BRIDGE_JSON);
    expect(parsed).not.toBeNull();
    expect(parsed.url).toBe("http://127.0.0.1:41735");
    expect(parsed.bootstrapUrl).toBe("http://127.0.0.1:41735/?token=tok-1");
    expect(parsed.token).toBe("tok-1");
    expect(parsed.service).toBe("orchestrator-backlog-panel");

    const withBom = bridge.parseBridge("\uFEFF" + BRIDGE_JSON);
    expect(withBom).not.toBeNull();

    const trailing = bridge.parseBridge(
      JSON.stringify({ ...JSON.parse(BRIDGE_JSON), url: "http://127.0.0.1:41735/", bootstrapUrl: "" })
    );
    expect(trailing.url).toBe("http://127.0.0.1:41735");
    expect(trailing.bootstrapUrl).toBe("http://127.0.0.1:41735/?token=tok-1");

    expect(bridge.parseBridge(null)).toBeNull();
    expect(bridge.parseBridge("")).toBeNull();
    expect(bridge.parseBridge("not json")).toBeNull();
    expect(bridge.parseBridge(JSON.stringify({ ...JSON.parse(BRIDGE_JSON), schemaVersion: 2 }))).toBeNull();
    expect(bridge.parseBridge(JSON.stringify({ ...JSON.parse(BRIDGE_JSON), service: "other" }))).toBeNull();
    expect(bridge.parseBridge(JSON.stringify({ ...JSON.parse(BRIDGE_JSON), url: "" }))).toBeNull();
    expect(bridge.parseBridge(JSON.stringify({ ...JSON.parse(BRIDGE_JSON), token: 5 }))).toBeNull();
  });

  test("parseBridge rejects non-loopback, non-http, credential-bearing URLs and cross-origin bootstrap URLs", () => {
    const base = JSON.parse(BRIDGE_JSON);
    const parseWith = (overrides: Record<string, unknown>) => bridge.parseBridge(JSON.stringify({ ...base, ...overrides }));

    for (const url of [
      "http://evil.example:41735",
      "https://127.0.0.1:41735",
      "file:///C:/x",
      "http://user:pw@127.0.0.1:41735",
      "http://127.0.0.1:41735/other",
      "http://127.0.0.1:41735/?x=1",
    ]) {
      expect(parseWith({ url })).toBeNull();
    }
    expect(parseWith({ host: "evil.example" })).toBeNull();
    expect(parseWith({ port: 70000 })).toBeNull();
    expect(parseWith({ port: 41736 })).toBeNull();

    // A bootstrapUrl whose origin differs (or has credentials/https) is replaced with the synthesized URL.
    const synthesized = "http://127.0.0.1:41735/?token=tok-1";
    expect(parseWith({ bootstrapUrl: "http://evil.example:41735/?token=tok-1" }).bootstrapUrl).toBe(synthesized);
    expect(parseWith({ bootstrapUrl: "https://127.0.0.1:41735/?token=tok-1" }).bootstrapUrl).toBe(synthesized);
    expect(parseWith({ bootstrapUrl: "http://user:pw@127.0.0.1:41735/?token=tok-1" }).bootstrapUrl).toBe(synthesized);
    expect(parseWith({ bootstrapUrl: "file:///C:/x" }).bootstrapUrl).toBe(synthesized);

    // Valid loopback variants are accepted.
    expect(parseWith({ url: "http://localhost:41735", host: "localhost", bootstrapUrl: "" }).bootstrapUrl).toBe(
      "http://localhost:41735/?token=tok-1"
    );
    const ipv6 = parseWith({
      url: "http://[::1]:41735",
      host: "[::1]",
      bootstrapUrl: "http://[::1]:41735/?token=tok-1",
    });
    expect(ipv6).not.toBeNull();
    expect(ipv6.bootstrapUrl).toBe("http://[::1]:41735/?token=tok-1");
  });

  test("readBridge never throws and returns null for missing file or failing App", async () => {
    expect(await bridge.readBridge(null)).toBeNull();
    expect(await bridge.readBridge({ ReadDataFileAsync: async () => null })).toBeNull();
    expect(
      await bridge.readBridge({
        ReadDataFileAsync: async () => {
          throw new Error("boom");
        },
      })
    ).toBeNull();
    const loaded = await bridge.readBridge({ ReadDataFileAsync: async (name: string) => (name === "gui-bridge.json" ? BRIDGE_JSON : null) });
    expect(loaded.token).toBe("tok-1");
  });

  test("interpretToolResponse handles structured content, MCP errors, and HTTP errors", () => {
    const ok = bridge.interpretToolResponse({
      ok: true,
      status: 200,
      json: { content: [{ type: "text", text: "ok" }], structuredContent: { hello: "world" } },
    });
    expect(ok).toEqual({ ok: true, data: { hello: "world" }, error: null });

    const mcpError = bridge.interpretToolResponse({
      ok: true,
      status: 200,
      json: { isError: true, content: [{ type: "text", text: "session not found" }] },
    });
    expect(mcpError.ok).toBe(false);
    expect(mcpError.error).toBe("session not found");

    const httpError = bridge.interpretToolResponse({
      ok: false,
      status: 500,
      json: null,
      text: "internal failure",
    });
    expect(httpError.ok).toBe(false);
    expect(httpError.error).toBe("internal failure");

    const transport = bridge.interpretToolResponse({ ok: false, status: 0, json: null, text: "", error: "ECONNREFUSED" });
    expect(transport.ok).toBe(false);
    expect(transport.error).toBe("ECONNREFUSED");

    const noData = bridge.interpretToolResponse({ ok: true, status: 200, json: { content: [] } });
    expect(noData.ok).toBe(false);
    expect(noData.error).toContain("structured");
  });

  test("callToolWithRetry reloads gui-bridge.json once on 401 and retries once with the new token", async () => {
    installTask();
    const rotated = JSON.stringify({
      ...JSON.parse(BRIDGE_JSON),
      token: "tok-2",
      bootstrapUrl: "http://127.0.0.1:41735/?token=tok-2",
    });
    const calls: any[] = [];
    let reads = 0;
    const Http = {
      FetchAsync: async (req: any) => {
        calls.push(req);
        if (calls.length === 1) {
          return { ok: false, status: 401, json: { error: "unauthorized" }, text: "unauthorized" };
        }
        return okResult({ retried: true });
      },
    };
    const App = {
      ReadDataFileAsync: async () => {
        reads += 1;
        return rotated;
      },
    };
    const initial = bridge.parseBridge(BRIDGE_JSON);
    const out = await bridge.callToolWithRetry(Http, App, initial, "open_orchestrator_panel", {
      sessionId: "ses_test",
    });
    expect(reads).toBe(1);
    expect(calls.length).toBe(2);
    expect(calls[0].url).toBe("http://127.0.0.1:41735/api/tool");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers.Authorization).toBe("Bearer tok-1");
    expect(calls[0].json).toEqual({ name: "open_orchestrator_panel", args: { sessionId: "ses_test" } });
    expect(calls[0].timeout).toBe(20);
    expect(calls[1].headers.Authorization).toBe("Bearer tok-2");
    expect(out.bridge.token).toBe("tok-2");
    expect(out.response.status).toBe(200);
  });

  test("callToolWithRetry does not retry when the reloaded bridge is missing", async () => {
    const calls: any[] = [];
    const Http = {
      FetchAsync: async (req: any) => {
        calls.push(req);
        return { ok: false, status: 401, json: null, text: "unauthorized" };
      },
    };
    const App = { ReadDataFileAsync: async () => null };
    const out = await bridge.callToolWithRetry(
      Http,
      App,
      bridge.parseBridge(BRIDGE_JSON),
      "open_orchestrator_panel",
      {}
    );
    expect(calls.length).toBe(1);
    expect(out.response.status).toBe(401);
    expect(out.bridge.token).toBe("tok-1");
  });
});

describe("gui/format.js", () => {
  const format = loadCjs("format.js");

  test("pure mappings and labels (new unambiguous shortId format)", () => {
    // shortId now renders `head…tail·hash`, not the old prefix-only slice(0, 8).
    expect(format.shortId("abcdef1234567890")).toBe("abcd…7890·7e");
    expect(format.shortId("abcdef1234567890")).not.toBe("abcdef12");
    expect(format.shortId("abc")).toBe("abc");
    expect(format.shortId("abcdef123456", 4)).toBe("abc…");
    expect(format.shortId(null)).toBe("");
    expect(format.titleCase("in_progress")).toBe("In progress");
    expect(format.titleCase("running")).toBe("Running");
    expect(format.titleCase(null)).toBe("");

    expect(format.liveStatusVariant("running")).toBe("success");
    expect(format.liveStatusVariant("idle")).toBe("neutral");
    expect(format.liveStatusVariant("killed")).toBe("danger");
    expect(format.liveStatusVariant("weird")).toBe("neutral");

    expect(format.backlogStatusVariant("draft")).toBe("neutral");
    expect(format.backlogStatusVariant("held")).toBe("warning");
    expect(format.backlogStatusVariant("sent")).toBe("success");

    expect(format.severityVariant("critical")).toBe("danger");
    expect(format.severityVariant("high")).toBe("danger");
    expect(format.severityVariant("medium")).toBe("warning");
    expect(format.severityVariant("human_gate")).toBe("warning");
    expect(format.severityVariant("low")).toBe("neutral");

    expect(format.nodeTitle({ role: "Lead", typeName: "orchestrator" })).toBe("Lead");
    expect(format.nodeTitle({ typeName: "worker" })).toBe("worker");
    expect(format.nodeTitle({ conversationId: "abcdef001122" })).toBe(format.shortId("abcdef001122"));
    expect(format.nodeTitle({ conversationId: "abcdef001122" })).not.toBe("abcdef00");
    expect(format.nodeTitle(null)).toBe("Unknown node");

    expect(format.recipientLabel(null)).toBe("general");
    expect(format.recipientLabel({ mode: "general" })).toBe("general");
    expect(format.recipientLabel({ syntaxToken: "[Worker]", role: "worker" })).toBe("[Worker]");
    expect(format.recipientLabel({ role: "worker", conversationId: "child-conv-0002" })).toBe("worker");
    expect(format.recipientLabel({ conversationId: "child-conv-0002" })).toBe(format.shortId("child-conv-0002"));
    expect(format.recipientLabel({ conversationId: "child-conv-0002" })).not.toBe("child-co");

    expect(
      format.reviewSummaryLine({
        preset: "trinity-8-12",
        scopeType: "session",
        hasOwnOverride: true,
        enabled: true,
        minRounds: 2,
        currentRound: 1,
        maxIterations: 12,
        allowSpawnSubagents: true,
        maxChildSubagents: 8,
        handoffRule: "auto",
      })
    ).toBe(
      "trinity-8-12 · session · own override · rounds 1/12 (min 2) · spawn on · max children 8 · handoff auto"
    );
    expect(format.reviewSummaryLine(null)).toBe("");
    expect(format.sourcesSummary(null)).toBe("");
    expect(format.sourcesSummary({ preset: "default", minRounds: "scope" })).toBe("preset: default · minRounds: scope");
    expect(format.sourcesSummary(["a", "b"])).toBe("a, b");
  });

  test("shortId separates the colliding ses_d69f batch (no shared prefix label)", () => {
    const ids = ["ses_d69fAAAA1111", "ses_d69fBBBB2222", "ses_d69fCCCC3333"];
    const shorts = ids.map((id: string) => format.shortId(id));
    for (const s of shorts) {
      expect(typeof s).toBe("string");
      expect(s.length).toBeGreaterThan(0);
      expect(s).not.toBe("ses_d69f");
      expect(s).toContain("…");
    }
    expect(new Set(shorts).size).toBe(3);
    expect(shorts[0]).toMatch(/1111/);
    expect(shorts[1]).toMatch(/2222/);
    expect(shorts[2]).toMatch(/3333/);
    // Residual collisions (identical IDs in one list) are disambiguated deterministically.
    const dup = ["ses_d69fAAAA1111", "ses_d69fAAAA1111", "ses_d69fBBBB2222"];
    const distinct = format.distinctShortIds(dup);
    expect(new Set(distinct).size).toBe(3);
    expect(distinct).toEqual(format.distinctShortIds(dup));
  });

  test("flattenTree returns preorder entries with depths and tolerates null", () => {
    expect(format.flattenTree(null)).toEqual([]);
    const root = {
      conversationId: "r",
      children: [
        { conversationId: "a", children: [{ conversationId: "a1", children: [] }] },
        { conversationId: "b", children: [] },
      ],
    };
    const flat = format.flattenTree(root);
    expect(flat.map((entry: any) => entry.node.conversationId)).toEqual(["r", "a", "a1", "b"]);
    expect(flat.map((entry: any) => entry.depth)).toEqual([0, 1, 2, 1]);
  });

  test("local time formatters", () => {
    const ms = Date.UTC(2026, 11, 20, 10, 5, 6);
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    expect(format.formatLocalTime(ms)).toBe(`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`);
    expect(format.formatTimestamp(ms)).toBe(
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    );
    expect(format.formatLocalTime("not-a-date")).toBe("—");
    expect(format.formatTimestamp(null)).toBe("—");
  });
});

describe("gui/init.js panel and command integration", () => {
  test("registers the panel and command, refreshes both tools, and renders all four tabs", async () => {
    installTask();
    const harness = createHarness({
      readBridge: async () => BRIDGE_JSON,
      fetchTool: async (req: any) => {
        const name = req.json && req.json.name;
        if (name === "open_orchestrator_panel") return okResult(SAMPLE_PANEL);
        if (name === "app_get_review_settings") return okResult(SAMPLE_REVIEW);
        return { ok: false, status: 404, json: null, text: "unknown tool" };
      },
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);

    expect(harness.panels.length).toBe(1);
    expect(harness.commands.length).toBe(1);
    const panel = harness.panels[0];
    const command = harness.commands[0];

    expect(panel.id).toBe("main");
    expect(panel.title).toBe("Orchestrators & Backlog");
    expect(panel.description).toBe("Orchestrator hierarchy, backlog, review policy, and stalled agents");
    expect(panel.icon).toBe("bullet-list");
    expect(panel.launcher).toBe(true);
    expect(panel.mobile).toEqual({
      title: "Orchestrators & Backlog",
      order: 30,
      kind: "menu",
      icon: "bullet-list",
    });
    expect(typeof panel.onFocus).toBe("function");
    expect(typeof panel.render).toBe("function");

    expect(command.id).toBe("open");
    expect(command.title).toBe("Orchestrators & Backlog: Toggle panel");
    expect(command.group).toBe("View");
    expect(command.section).toBe("session");
    expect(command.slash.name).toBe("backlog");
    expect(command.requiresSession).toBe(true);

    command.run();
    expect(harness.layoutCalls[0]).toEqual(["TogglePanel", "main"]);
    await flush();

    expect(harness.httpCalls.length).toBe(2);
    const panelCall = harness.httpCalls.find((c: any) => c.json.name === "open_orchestrator_panel");
    const reviewCall = harness.httpCalls.find((c: any) => c.json.name === "app_get_review_settings");
    expect(panelCall.url).toBe("http://127.0.0.1:41735/api/tool");
    expect(panelCall.method).toBe("POST");
    expect(panelCall.headers.Authorization).toBe("Bearer tok-1");
    expect(panelCall.timeout).toBe(20);
    expect(panelCall.json.args).toEqual({ sessionId: "ses_test", defaultTab: "orchestrators" });
    expect(reviewCall.headers.Authorization).toBe("Bearer tok-1");
    expect(reviewCall.json.args).toEqual({ sessionId: "ses_test" });

    // Agents tab (initial)
    let tree = panel.render(fakeView, PROPS);
    expect(tree).not.toBeNull();
    expect(tree.type).toBe("col");
    let serialized = JSON.stringify(tree);
    for (const expected of [
      "Orchestrators & Backlog",
      "Open web panel",
      "Agents",
      "Backlog",
      "Review Policy",
      "Stalled",
      "Lead Orchestrator",
      "Worker Subagent",
      "Killed Subagent",
      "Running",
      "Idle",
      "Killed",
      "Active",
      "Idle history",
      "Total nodes",
      "Max depth",
      "Updated " + todayTime(),
    ]) {
      expect(serialized).toContain(expected);
    }

    // Live-region status + accessible interactive rows (focusable/selected/label)
    expect(textPropsByKey(tree, "status-text").role).toBe("status");
    const childRow = findByKey(tree, "node-child-conv-0002");
    expect(childRow).not.toBeNull();
    expect(childRow.props.focusable).toBe(true);
    expect(childRow.props.selected).toBe(false);
    expect(childRow.props.label).toContain("Worker Subagent");
    expect(childRow.props.label).toContain("Running");
    expect(childRow.props.label).not.toContain("selected");
    expect(findByKey(tree, "node-root-conv-0001").props.selected).toBe(false);

    // Select a node and verify the detail card
    childRow.props.onPress({});
    tree = panel.render(fakeView, PROPS);
    serialized = JSON.stringify(tree);
    const selectedChildRow = findByKey(tree, "node-child-conv-0002");
    expect(selectedChildRow.props.selected).toBe(true);
    expect(selectedChildRow.props.focusable).toBe(true);
    expect(selectedChildRow.props.label).toContain("Running");
    expect(selectedChildRow.props.label).toContain("selected");
    expect(findByKey(tree, "node-root-conv-0001").props.selected).toBe(false);
    for (const expected of [
      "Selected node",
      "child-conv-0002",
      "Worker Subagent",
      "file:///transcripts/child.jsonl",
      "kill proof",
      "Child excerpt",
      "provider/model-y",
      "SILENT_SUBAGENT",
      "fast-3-pass",
    ]) {
      expect(serialized).toContain(expected);
    }

    // Open web panel
    const webButton = findByKey(tree, "web-button");
    expect(webButton).not.toBeNull();
    webButton.props.onPress({});
    expect(harness.external).toEqual(["http://127.0.0.1:41735/?token=tok-1"]);

    // Backlog tab
    switchTab(tree, "backlog");
    tree = panel.render(fakeView, PROPS);
    serialized = JSON.stringify(tree);
    for (const expected of [
      "Ship native panel",
      "Follow up on stall watcher",
      "2 items",
      "gui",
      "rune",
      "spawn-new-orchestrator",
      "general",
      "[Worker]",
      "Draft",
      "Held",
    ]) {
      expect(serialized).toContain(expected);
    }
    const backlogRow = findByKey(tree, "backlog-bl-1");
    expect(backlogRow).not.toBeNull();
    expect(backlogRow.props.focusable).toBe(true);
    expect(backlogRow.props.selected).toBe(false);
    expect(backlogRow.props.label).toContain("Ship native panel");
    expect(backlogRow.props.label).toContain("Draft");
    expect(backlogRow.props.label).not.toContain("selected");
    expect(findByKey(tree, "backlog-bl-2").props.focusable).toBe(true);
    backlogRow.props.onPress({});
    tree = panel.render(fakeView, PROPS);
    serialized = JSON.stringify(tree);
    const selectedBacklogRow = findByKey(tree, "backlog-bl-1");
    expect(selectedBacklogRow.props.selected).toBe(true);
    expect(selectedBacklogRow.props.label).toContain("selected");
    expect(findByKey(tree, "backlog-bl-2").props.selected).toBe(false);
    for (const expected of [
      "Selected backlog item",
      "bl-1",
      "Full backlog body for the prompt item.",
      "gui, rune",
      "spawn-new-orchestrator",
    ]) {
      expect(serialized).toContain(expected);
    }

    // Review Policy tab
    switchTab(tree, "review-policy");
    tree = panel.render(fakeView, PROPS);
    serialized = JSON.stringify(tree);
    for (const expected of [
      "Defaults",
      "fast-3-pass, trinity-8-12, frontier-11-15",
      "1–8 rounds",
      "trinity-8-12 · allowed models: inherit-session",
      "min passing score 8 · fail closed",
      "max children 8 · max depth 3 · handoff auto",
      "own override",
      "inherited",
      "preset fast-3-pass",
      loadCjs("format.js").shortId("orphan-scope-9999"),
    ]) {
      expect(serialized).toContain(expected);
    }
    const scopeRow = findByKey(tree, "scope-root-conv-0001");
    expect(scopeRow).not.toBeNull();
    expect(scopeRow.props.focusable).toBe(true);
    expect(scopeRow.props.selected).toBe(false);
    expect(scopeRow.props.label).not.toContain("selected");
    expect(findByKey(tree, "scope-child-conv-0002").props.focusable).toBe(true);
    scopeRow.props.onPress({});
    tree = panel.render(fakeView, PROPS);
    serialized = JSON.stringify(tree);
    const selectedScopeRow = findByKey(tree, "scope-root-conv-0001");
    expect(selectedScopeRow.props.selected).toBe(true);
    expect(selectedScopeRow.props.label).toContain("selected");
    expect(findByKey(tree, "scope-child-conv-0002").props.selected).toBe(false);
    for (const expected of [
      "Selected scope",
      "Root notes",
      "team",
      "Scope ID",
      "trinity-8-12",
      "round 1/12",
      "auto debug yes",
    ]) {
      expect(serialized).toContain(expected);
    }

    // Stalled tab
    switchTab(tree, "stalled");
    tree = panel.render(fakeView, PROPS);
    serialized = JSON.stringify(tree);
    for (const expected of [
      "Stalled",
      "Auto-recoverable",
      "Human gate",
      "Waiting on children",
      "SILENT_SUBAGENT, TRUNCATION_BURST",
      "Running subagent has produced no output",
      "High",
      "Worker Subagent",
    ]) {
      expect(serialized).toContain(expected);
    }

    // Refresh button triggers a new fetch of both tools
    const before = harness.httpCalls.length;
    const refreshButton = findByKey(tree, "refresh-button");
    expect(refreshButton).not.toBeNull();
    refreshButton.props.onPress({});
    await flush();
    expect(harness.httpCalls.length).toBe(before + 2);

    // onFocus and RoutedChanged also trigger refresh
    panel.onFocus(PROPS);
    await flush();
    expect(harness.httpCalls.length).toBe(before + 4);
    harness.setRouted("ses_test");
    harness.triggerRoutedChanged();
    await flush();
    expect(harness.httpCalls.length).toBe(before + 6);
  });

  test("stale responses never overwrite newer requests and dispose stops refreshes", async () => {
    installTask();
    const pending: Array<{ req: any; resolve: (value: any) => void }> = [];
    const harness = createHarness({
      readBridge: async () => BRIDGE_JSON,
      fetchTool: (req: any) =>
        new Promise((resolve) => {
          pending.push({ req, resolve });
        }),
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];
    const take = (sid: string, tool: string) => {
      const index = pending.findIndex(
        (p) => p.req.json && p.req.json.name === tool && p.req.json.args && p.req.json.args.sessionId === sid
      );
      const found = pending[index];
      if (!found) throw new Error(`no pending ${tool} for ${sid}`);
      pending.splice(index, 1);
      return found;
    };
    const oldPanel = {
      ...SAMPLE_PANEL,
      tree: {
        ...SAMPLE_PANEL.tree,
        stats: { ...SAMPLE_PANEL.tree.stats, nodeCount: 1 },
        root: {
          conversationId: "old-root",
          kind: "orchestrator",
          status: "idle",
          liveStatus: "idle",
          statusSource: "transcript",
          typeName: "orchestrator",
          role: "Old Session Role",
          children: [],
        },
      },
      stallSummary: {
        stalledCount: 0,
        autoRecoverableCount: 0,
        humanGateCount: 0,
        waitingOnChildrenCount: 0,
        stalledByNodeId: {},
      },
    };
    const oldReview = {
      ...SAMPLE_REVIEW,
      effectiveByScopeId: { "old-root": SAMPLE_REVIEW.effectiveByScopeId["orphan-scope-9999"] },
      defaults: { ...SAMPLE_REVIEW.defaults, qaPipeline: { ...SAMPLE_REVIEW.defaults.qaPipeline, preset: "old-preset" } },
    };

    panel.onFocus({ ...PROPS, sessionId: "ses_old" });
    await flush();
    take("ses_old", "open_orchestrator_panel").resolve(okResult(oldPanel));
    await flush();
    const oldReviewReq = take("ses_old", "app_get_review_settings");

    panel.onFocus({ ...PROPS, sessionId: "ses_new" });
    await flush();
    take("ses_new", "open_orchestrator_panel").resolve(okResult(SAMPLE_PANEL));
    await flush();
    take("ses_new", "app_get_review_settings").resolve(okResult(SAMPLE_REVIEW));
    await flush();

    // Now deliver the stale old-session review response.
    oldReviewReq.resolve(okResult(oldReview));
    await flush();

    let tree = panel.render(fakeView, { ...PROPS, sessionId: "ses_new" });
    let serialized = JSON.stringify(tree);
    expect(serialized).toContain("Lead Orchestrator");
    expect(serialized).not.toContain("Old Session Role");
    switchTab(tree, "review-policy");
    tree = panel.render(fakeView, { ...PROPS, sessionId: "ses_new" });
    serialized = JSON.stringify(tree);
    expect(serialized).toContain("trinity-8-12");
    expect(serialized).not.toContain("old-preset");

    // Disposing suppresses further refreshes and redraws.
    harness.dispose();
    const callsBefore = harness.httpCalls.length;
    const firesBefore = harness.signals[0].Version();
    panel.onFocus({ ...PROPS, sessionId: "ses_new" });
    await flush();
    expect(harness.httpCalls.length).toBe(callsBefore);
    await flush();
    expect(harness.signals[0].Version()).toBe(firesBefore);
  });

  test("missing bridge renders offline guidance and does not call the HTTP bridge", async () => {
    installTask();
    const harness = createHarness({
      readBridge: async () => null,
      fetchTool: async () => okResult(SAMPLE_PANEL),
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];
    panel.onFocus(PROPS);
    await flush();
    expect(harness.httpCalls.length).toBe(0);
    const tree = panel.render(fakeView, PROPS);
    const serialized = JSON.stringify(tree);
    expect(serialized).toContain("gui-bridge.json");
    expect(serialized).toContain("plugin data dir");
    expect(serialized).toContain("restart OpenCode");
    expect(serialized).toContain("Panel bridge unavailable");
    expect(serialized).toContain("Offline");
  });

  test("fetch errors show a Retry button and review failures keep panel data", async () => {
    installTask();
    let panelMode = "fail";
    const harness = createHarness({
      readBridge: async () => BRIDGE_JSON,
      fetchTool: async (req: any) => {
        if (req.json.name === "open_orchestrator_panel") {
          if (panelMode === "fail") {
            return { ok: false, status: 0, json: null, text: "", error: "connect ECONNREFUSED" };
          }
          return okResult(SAMPLE_PANEL);
        }
        if (panelMode === "fail" || panelMode === "review-fail") {
          return { ok: false, status: 500, json: null, text: "review offline" };
        }
        return okResult(SAMPLE_REVIEW);
      },
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];

    panel.onFocus(PROPS);
    await flush();
    let tree = panel.render(fakeView, PROPS);
    let serialized = JSON.stringify(tree);
    expect(serialized).toContain("Panel bridge request failed");
    expect(serialized).toContain("connect ECONNREFUSED");
    expect(serialized).toContain("Retry");
    expect(serialized).toContain("Error");
    expect(textPropsByKey(tree, "status-text").role).toBe("status");
    const errorHeading = findNode(
      tree,
      (n) => n.props === "Panel bridge request failed" && n.type === "text"
    );
    expect(errorHeading).not.toBeNull();
    expect(textProps(errorHeading).role).toBe("alert");
    const errorMessage = findNode(tree, (n) => n.props === "connect ECONNREFUSED" && n.type === "text");
    expect(errorMessage).not.toBeNull();
    expect(textProps(errorMessage).role).toBe("alert");

    panelMode = "review-fail";
    const retry = findByKey(tree, "retry-button");
    expect(retry).not.toBeNull();
    retry.props.onPress({});
    await flush();
    tree = panel.render(fakeView, PROPS);
    serialized = JSON.stringify(tree);
    expect(serialized).toContain("Lead Orchestrator");
    expect(serialized).not.toContain("Panel bridge request failed");
    switchTab(tree, "review-policy");
    tree = panel.render(fakeView, PROPS);
    serialized = JSON.stringify(tree);
    expect(serialized).toContain("Review policy unavailable: review offline");
    const reviewAlert = findNode(
      tree,
      (n) => n.props === "Review policy unavailable: review offline" && n.type === "text"
    );
    expect(reviewAlert).not.toBeNull();
    expect(textProps(reviewAlert).role).toBe("alert");
  });

  test("loading refresh text announces role=status while a request is in flight", async () => {
    installTask();
    let resolvePanel: ((value: any) => void) | null = null;
    const harness = createHarness({
      readBridge: async () => BRIDGE_JSON,
      fetchTool: async (req: any) => {
        if (req.json.name === "open_orchestrator_panel") {
          return new Promise((resolve) => {
            resolvePanel = resolve;
          });
        }
        return okResult(SAMPLE_REVIEW);
      },
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];
    panel.onFocus(PROPS);
    await flush();
    let tree = panel.render(fakeView, PROPS);
    const loadingProps = textPropsByKey(tree, "loading-text");
    expect(loadingProps).not.toBeNull();
    expect(loadingProps.role).toBe("status");
    expect(textPropsByKey(tree, "status-text").role).toBe("status");
    resolvePanel!(okResult(SAMPLE_PANEL));
    await flush();
    tree = panel.render(fakeView, PROPS);
    expect(textPropsByKey(tree, "loading-text")).toBeNull();
    expect(textPropsByKey(tree, "status-text").role).toBe("status");
  });

  test("empty payloads and null stall summary render safely on every tab", async () => {
    installTask();
    const emptyPanel = {
      view: "agents",
      defaultTab: "orchestrators",
      panelUrl: "",
      panelBaseUrl: "",
      sessions: [],
      activeSessionId: "ses_test",
      tree: { sessionId: "ses_test", root: null, stats: {}, warnings: [] },
      stallSummary: null,
      reviewSummaryByScopeId: {},
      backlogCount: 0,
      backlogItems: [],
    };
    const harness = createHarness({
      readBridge: async () => BRIDGE_JSON,
      fetchTool: async (req: any) => {
        if (req.json.name === "open_orchestrator_panel") return okResult(emptyPanel);
        return { ok: true, status: 200, json: { content: [], structuredContent: { sessionId: "ses_test", presets: {}, defaults: {}, effectiveByScopeId: {} } } };
      },
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];
    panel.onFocus(PROPS);
    await flush();

    let tree = panel.render(fakeView, PROPS);
    expect(JSON.stringify(tree)).toContain("No orchestrator tree for this session.");
    switchTab(tree, "backlog");
    tree = panel.render(fakeView, PROPS);
    expect(JSON.stringify(tree)).toContain("No backlog items.");
    switchTab(tree, "review-policy");
    tree = panel.render(fakeView, PROPS);
    expect(JSON.stringify(tree)).toContain("No scopes have review policy settings.");
    switchTab(tree, "stalled");
    tree = panel.render(fakeView, PROPS);
    expect(JSON.stringify(tree)).toContain("Stall summary is unavailable for this session.");
  });

  test("stalledCount zero shows the healthy empty state", async () => {
    installTask();
    const healthyPanel = {
      ...SAMPLE_PANEL,
      stallSummary: {
        stalledCount: 0,
        autoRecoverableCount: 0,
        humanGateCount: 0,
        waitingOnChildrenCount: 0,
        stalledByNodeId: {},
      },
    };
    const harness = createHarness({
      readBridge: async () => BRIDGE_JSON,
      fetchTool: async (req: any) => {
        if (req.json.name === "open_orchestrator_panel") return okResult(healthyPanel);
        return okResult(SAMPLE_REVIEW);
      },
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];
    panel.onFocus(PROPS);
    await flush();
    let tree = panel.render(fakeView, PROPS);
    switchTab(tree, "stalled");
    tree = panel.render(fakeView, PROPS);
    const serialized = JSON.stringify(tree);
    expect(serialized).toContain("No stalled agents detected");
    expect(serialized).toContain("Auto-recoverable");
  });

  test("colliding ses_d69f batch: distinct shortId row labels, nested depth gutter/connector cues, and Active vs Idle sections", async () => {
    installTask();
    const format = loadCjs("format.js");
    const harness = createHarness({
      readBridge: async () => BRIDGE_JSON,
      fetchTool: async (req: any) => {
        if (req.json.name === "open_orchestrator_panel") return okResult(COLLIDING_PANEL);
        return okResult(SAMPLE_REVIEW);
      },
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];
    panel.onFocus(PROPS);
    await flush();

    let tree = panel.render(fakeView, PROPS);
    const serialized = JSON.stringify(tree);
    const findText = (key: string): string | null => {
      const walk = (node: any): string | null => {
        if (!node || typeof node !== "object") return null;
        if (Array.isArray(node)) {
          for (const child of node) {
            const found = walk(child);
            if (found !== null) return found;
          }
          return null;
        }
        if (node.type === "text" && Array.isArray(node.children)) {
          for (const opt of node.children) {
            if (opt && typeof opt === "object" && opt.key === key) {
              return typeof node.props === "string" ? node.props : "";
            }
          }
        }
        if (Array.isArray(node.children)) {
          for (const child of node.children) {
            const found = walk(child);
            if (found !== null) return found;
          }
        }
        return null;
      };
      return walk(tree);
    };

    // Defect 1: every same-batch ses_d69f node renders a distinct shortId label (no shared "ses_d69f").
    const batchIds = [
      "ses_d69fAAAA1111",
      "ses_d69fBBBB2222",
      "ses_d69fCCCC3333",
      "ses_d69fDDDD4444",
      "ses_d69fEEEE5555",
      "ses_d69fFFFF6666",
      "ses_d69fHHHH8888",
      "ses_d69fGGGG7777",
    ];
    const shorts = batchIds.map((id) => format.shortId(id));
    expect(new Set(shorts).size).toBe(batchIds.length);
    const rowLabels = batchIds.map((id) => {
      const meta = findText("node-meta-" + id);
      expect(meta).not.toBeNull();
      expect(meta as string).toContain(format.shortId(id));
      expect(meta as string).not.toContain("ses_d69f");
      expect(meta as string).not.toBe(id.slice(0, 8));
      return meta as string;
    });
    expect(new Set(rowLabels).size).toBe(batchIds.length);

    // Selecting a node keeps the full Conversation ID in the detail card.
    const depthRow = findByKey(tree, "node-ses_d69fCCCC3333");
    expect(depthRow).not.toBeNull();
    depthRow.props.onPress({});
    tree = panel.render(fakeView, PROPS);
    const detail = findByKey(tree, "node-detail");
    expect(detail).not.toBeNull();
    const detailJson = JSON.stringify(detail);
    expect(detailJson).toContain("Conversation ID");
    expect(detailJson).toContain("ses_d69fCCCC3333");

    // Defect 2: nested root -> L1 -> L2 -> L3 -> L4 rows render depth gutter, connector, indent, and depth cues.
    const chain: Array<[string, number, string]> = [
      ["ses_rootAAAAAAAA", 0, ""],
      ["ses_d69fAAAA1111", 1, "ses_rootAAAAAAAA"],
      ["ses_d69fBBBB2222", 2, "ses_d69fAAAA1111"],
      ["ses_d69fCCCC3333", 3, "ses_d69fBBBB2222"],
      ["ses_d69fDDDD4444", 4, "ses_d69fCCCC3333"],
    ];
    for (const [id, depth, parentId] of chain) {
      const row = findByKey(tree, "node-" + id);
      expect(row).not.toBeNull();
      const rowJson = JSON.stringify(row);
      // depth gutter / connector / indent cue identifiers
      expect(rowJson).toContain("depth-gutter-" + id);
      expect(rowJson).toContain("depth-connector-" + id);
      expect(rowJson).toContain("depth-indent-" + id);
      if (depth === 0) {
        expect(rowJson).toContain("●");
        expect(rowJson).toContain("Root");
        expect(rowJson).toContain("L0");
      } else {
        expect(rowJson).toContain("└─");
        expect(rowJson).toContain(format.depthCue(depth));
        expect(rowJson).toContain("Depth L" + depth);
        expect(rowJson).toContain("depth " + depth);
        expect(rowJson).toContain("parent " + format.shortId(parentId));
      }
    }
    // Deeper rows carry strictly more connector indentation than shallower rows.
    expect(JSON.stringify(findByKey(tree, "node-ses_d69fCCCC3333"))).toContain(format.depthCue(3));
    expect(format.depthCue(3).length).toBeGreaterThan(format.depthCue(1).length);
    // The depth gutter grows with depth so L4+ connectors are not clipped, and the Ln label is 10px text-weak.
    const rootGutter = findByKey(tree, "depth-gutter-ses_rootAAAAAAAA");
    const l4Gutter = findByKey(tree, "depth-gutter-ses_d69fDDDD4444");
    expect(l4Gutter.props.w).toBeGreaterThan(rootGutter.props.w);
    expect(l4Gutter.props.w).toBeGreaterThanOrEqual(60);
    const depthLabel = textPropsByKey(tree, "depth-indent-ses_d69fDDDD4444");
    expect(depthLabel).not.toBeNull();
    expect(depthLabel.size).toBe(10);
    expect(depthLabel.color).toBe("text-weak");
    expect(textPropsByKey(tree, "depth-indent-ses_rootAAAAAAAA").size).toBe(10);

    // Defect 3: Active (running) is grouped separately from Idle history with accurate non-misleading counts.
    const activeHeader = findByKey(tree, "agents-active-header");
    const idleHeader = findByKey(tree, "agents-idle-header");
    expect(activeHeader).not.toBeNull();
    expect(idleHeader).not.toBeNull();
    const activeJson = JSON.stringify(activeHeader);
    expect(activeJson).toContain("Active");
    expect(activeJson).toContain("running now");
    expect(activeJson).toContain('"text":"1"');
    const idleJson = JSON.stringify(idleHeader);
    expect(idleJson).toContain("Idle history");
    expect(idleJson).toContain("not running now");
    expect(idleJson).toContain('"text":"8"');
    expect(serialized).toContain('"badge":"1 active"');
    const metricActive = JSON.stringify(findByKey(tree, "metric-0"));
    expect(metricActive).toContain("Active");
    expect(metricActive).toContain('"value":1');
    const metricIdle = JSON.stringify(findByKey(tree, "metric-1"));
    expect(metricIdle).toContain("Idle history");
    expect(metricIdle).toContain('"value":8');
    const metricTotal = JSON.stringify(findByKey(tree, "metric-3"));
    expect(metricTotal).toContain("Total nodes");
    expect(metricTotal).toContain('"value":9');

    // The running node renders under Active (before the Idle history header); idle nodes render after it.
    const runningPos = serialized.indexOf('"key":"node-ses_d69fGGGG7777"');
    const idleHeaderPos = serialized.indexOf('"key":"agents-idle-header"');
    const l1Pos = serialized.indexOf('"key":"node-ses_d69fAAAA1111"');
    expect(runningPos).toBeGreaterThan(-1);
    expect(runningPos).toBeLessThan(idleHeaderPos);
    expect(l1Pos).toBeGreaterThan(idleHeaderPos);
    expect(JSON.stringify(findByKey(tree, "node-ses_d69fGGGG7777"))).toContain("Running");
    expect(JSON.stringify(findByKey(tree, "node-ses_d69fAAAA1111"))).not.toContain('"text":"Running"');
  });

  test("focus, visibility, and bounded task.delay auto-refresh keep snapshots fresh; dispose cancels them", async () => {
    const delays: Array<{ seconds: number; cb: () => void; cancelled: boolean }> = [];
    (globalThis as any).task = {
      spawn(fn: any, ...args: any[]) {
        try {
          const result = fn(...args);
          if (result && typeof result.catch === "function") result.catch(() => {});
          return { cancel() {} };
        } catch {
          return { cancel() {} };
        }
      },
      wait: async () => 0,
      delay(seconds: number, cb: () => void) {
        const entry = { seconds, cb, cancelled: false };
        delays.push(entry);
        return {
          cancel() {
            entry.cancelled = true;
          },
        };
      },
      cancel(handle: any) {
        if (handle && typeof handle.cancel === "function") handle.cancel();
      },
      defer(fn: any, ...args: any[]) {
        return (this as any).spawn(fn, ...args);
      },
    };
    const harness = createHarness({
      readBridge: async () => BRIDGE_JSON,
      fetchTool: async (req: any) => {
        if (req.json.name === "open_orchestrator_panel") return okResult(SAMPLE_PANEL);
        return okResult(SAMPLE_REVIEW);
      },
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];

    const latestDelay = () => delays[delays.length - 1]!;
    panel.onFocus(PROPS);
    await flush();
    expect(harness.httpCalls.length).toBe(2);
    expect(delays.length).toBe(1);
    expect(delays[0]!.seconds).toBe(15);

    // Auto-refresh tick on the Agents tab fetches only the panel tool (lazy review settings) and reschedules.
    let calls = harness.httpCalls.length;
    latestDelay().cb();
    await flush();
    expect(harness.httpCalls.length).toBe(calls + 1);
    expect(harness.httpCalls[harness.httpCalls.length - 1].json.name).toBe("open_orchestrator_panel");
    expect(delays.length).toBe(2);
    const rendered = JSON.stringify(panel.render(fakeView, PROPS));
    expect(rendered).toContain("Updated " + todayTime());
    expect(rendered).toContain("auto-refresh 15s");

    // While unfocused, ticks do not fetch but keep rescheduling.
    harness.triggerFocus(false);
    calls = harness.httpCalls.length;
    latestDelay().cb();
    await flush();
    expect(harness.httpCalls.length).toBe(calls);
    expect(delays.length).toBe(3);

    // Regaining focus refreshes immediately.
    harness.triggerFocus(true);
    await flush();
    expect(harness.httpCalls.length).toBe(calls + 2);
    calls = harness.httpCalls.length;

    // Visibility hidden pauses ticks; restoring visibility refreshes immediately.
    harness.triggerVisibility(false);
    latestDelay().cb();
    await flush();
    expect(harness.httpCalls.length).toBe(calls);
    calls = harness.httpCalls.length;
    harness.triggerVisibility(true);
    await flush();
    expect(harness.httpCalls.length).toBe(calls + 2);

    // Dispose cancels the pending task.delay handle and blocks further ticks.
    const pending = latestDelay();
    expect(pending.cancelled).toBe(false);
    harness.dispose();
    expect(pending.cancelled).toBe(true);
    calls = harness.httpCalls.length;
    const delayCount = delays.length;
    pending.cb();
    await flush();
    expect(harness.httpCalls.length).toBe(calls);
    expect(delays.length).toBe(delayCount);
  });

  test("review settings refresh lazily on tab activation, manual refresh, and session change, not every auto tick", async () => {
    const delays: Array<{ seconds: number; cb: () => void; cancelled: boolean }> = [];
    (globalThis as any).task = {
      spawn(fn: any, ...args: any[]) {
        try {
          const result = fn(...args);
          if (result && typeof result.catch === "function") result.catch(() => {});
          return { cancel() {} };
        } catch {
          return { cancel() {} };
        }
      },
      wait: async () => 0,
      delay(seconds: number, cb: () => void) {
        const entry = { seconds, cb, cancelled: false };
        delays.push(entry);
        return {
          cancel() {
            entry.cancelled = true;
          },
        };
      },
      cancel(handle: any) {
        if (handle && typeof handle.cancel === "function") handle.cancel();
      },
      defer(fn: any, ...args: any[]) {
        return (this as any).spawn(fn, ...args);
      },
    };
    const harness = createHarness({
      readBridge: async () => BRIDGE_JSON,
      fetchTool: async (req: any) => {
        if (req.json.name === "open_orchestrator_panel") return okResult(SAMPLE_PANEL);
        return okResult(SAMPLE_REVIEW);
      },
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];
    const names = () => harness.httpCalls.map((c: any) => c.json.name);
    const latestDelay = () => delays[delays.length - 1]!;

    // Initial load fetches both tools (review is null).
    panel.onFocus(PROPS);
    await flush();
    expect(names()).toEqual(["open_orchestrator_panel", "app_get_review_settings"]);

    // Auto-refresh tick on Agents fetches only the panel payload.
    let calls = harness.httpCalls.length;
    latestDelay().cb();
    await flush();
    expect(harness.httpCalls.length).toBe(calls + 1);
    expect(names()[names().length - 1]).toBe("open_orchestrator_panel");

    // First activation of Review Policy fetches the review settings plus panel.
    let tree = panel.render(fakeView, PROPS);
    switchTab(tree, "review-policy");
    calls = harness.httpCalls.length;
    await flush();
    expect(harness.httpCalls.length).toBe(calls + 2);
    expect(names().slice(-2)).toEqual(["open_orchestrator_panel", "app_get_review_settings"]);

    // Auto-refresh while Review Policy is active keeps the review settings fresh.
    calls = harness.httpCalls.length;
    latestDelay().cb();
    await flush();
    expect(harness.httpCalls.length).toBe(calls + 2);
    expect(names().slice(-2)).toEqual(["open_orchestrator_panel", "app_get_review_settings"]);

    // Manual refresh fetches both tools.
    tree = panel.render(fakeView, PROPS);
    switchTab(tree, "agents");
    tree = panel.render(fakeView, PROPS);
    const refreshButton = findByKey(tree, "refresh-button");
    calls = harness.httpCalls.length;
    refreshButton.props.onPress({});
    await flush();
    expect(harness.httpCalls.length).toBe(calls + 2);

    // Session change resets review settings and fetches both for the new session.
    calls = harness.httpCalls.length;
    harness.setRouted("ses_other");
    harness.triggerRoutedChanged();
    await flush();
    expect(harness.httpCalls.length).toBe(calls + 2);
    const newCalls = harness.httpCalls.slice(-2);
    expect(newCalls.map((c: any) => c.json.name)).toEqual(["open_orchestrator_panel", "app_get_review_settings"]);
    expect(newCalls.every((c: any) => c.json.args.sessionId === "ses_other")).toBe(true);
  });

  test("401 triggers a single gui-bridge.json re-read and a single retry with the rotated token", async () => {
    installTask();
    let reads = 0;
    const harness = createHarness({
      readBridge: async () => {
        reads += 1;
        return reads === 1 ? BRIDGE_JSON : ROTATED_BRIDGE_JSON;
      },
      fetchTool: async (req: any) => {
        if (req.headers.Authorization === "Bearer tok-1") {
          return { ok: false, status: 401, json: { error: "unauthorized" }, text: "unauthorized" };
        }
        if (req.json.name === "open_orchestrator_panel") return okResult(SAMPLE_PANEL);
        if (req.json.name === "app_get_review_settings") return okResult(SAMPLE_REVIEW);
        return { ok: false, status: 404, json: null, text: "unknown tool" };
      },
    });
    const { init } = loadGui();
    init.__fn(harness.ctx);
    const panel = harness.panels[0];
    panel.onFocus(PROPS);
    await flush();
    expect(reads).toBe(2);
    expect(harness.httpCalls.length).toBe(3);
    expect(harness.httpCalls.map((c: any) => c.headers.Authorization)).toEqual([
      "Bearer tok-1",
      "Bearer tok-2",
      "Bearer tok-2",
    ]);
    const serialized = JSON.stringify(panel.render(fakeView, PROPS));
    expect(serialized).toContain("Lead Orchestrator");
    expect(serialized).not.toContain("Panel bridge request failed");
  });
});
