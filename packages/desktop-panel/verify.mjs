import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const source = fs.readFileSync(path.join(here, "init.js"), "utf8");

function makeSignal() {
  let version = 0;
  const handlers = [];
  return {
    Version: () => version,
    Fire: () => {
      version += 1;
      for (const handler of handlers.slice()) handler();
    },
    Connect: (handler) => {
      handlers.push(handler);
      return { Disconnect: () => { const i = handlers.indexOf(handler); if (i >= 0) handlers.splice(i, 1); } };
    },
  };
}

const state = {
  scheme: "system",
  embeds: new Map(),
  embedCounter: 0,
  httpCalls: [],
  toasts: [],
  openedPanels: [],
  external: [],
  layoutToggles: 0,
  navigates: [],
  discovery: {
    ok: true,
    harnesses: [
      { id: "opencode-gui", name: "OpenCode (GUI)", kind: "gui", supported: true, installed: true, running: true, version: "2.6.6", surfaces: ["windows"], debugCapabilities: ["hooks", "server-api"], supportReason: "supported reason", capabilities: { supported: true, family: "opencode", coreObjects: ["session", "agent", "subagent", "gate"], features: { roles: ["build", "plan"], gates: ["permission"] }, summary: "OpenCode capability summary" } },
      { id: "claude-code-tui", name: "Claude Code (TUI)", kind: "tui", supported: true, installed: true, running: false, version: "2.1.346", surfaces: ["path"], debugCapabilities: ["hooks", "stream-json"], supportReason: "supported reason", capabilities: { supported: true, family: "claude", coreObjects: ["session", "subagent", "hook", "gate"], features: { roles: ["main agent"], gates: ["permission allow/deny/ask"] }, summary: "Claude capability summary" } },
      { id: "copilot-cli", name: "GitHub Copilot CLI", kind: "tui", supported: false, installed: true, running: false, version: null, surfaces: ["path"], debugCapabilities: [], supportReason: "no adapter yet", capabilities: { supported: false, coreObjects: [], features: {}, reason: "no adapter" } },
    ],
    attached: null,
  },
  attached: null,
  compileCalls: [],
  builderOptions: {
    machineKinds: [{ value: "moore", label: "Moore Machine" }],
    stateKinds: [{ value: "initial", label: "Initial State" }, { value: "normal", label: "Normal State" }, { value: "accept", label: "Accepting State" }, { value: "gate", label: "Gate (Pause) State" }, { value: "error", label: "Error State" }],
    events: [{ value: "advance", label: "advance" }, { value: "0", label: "0" }, { value: "next", label: "next" }, { value: "prompt", label: "prompt" }],
    guards: [{ value: "tests_ok", label: "tests_ok" }],
    outputs: [{ value: "0", label: "0" }, { value: "1", label: "1" }],
    transitionActions: [{ value: "allow", label: "allow" }, { value: "pause", label: "pause" }],
    breakpointTools: [{ value: "Bash", label: "Bash" }],
    stateNameCandidates: [{ value: "Q1", label: "Q1" }, { value: "Q2", label: "Q2" }, { value: "Q3", label: "Q3" }, { value: "IDLE", label: "IDLE" }],
    automatonNameCandidates: [{ value: "Structured Moore Machine", label: "Structured Moore Machine" }],
    coreObjectIds: ["state", "transition", "guard"],
  },
  activeAutomaton: {
    automatonId: "aut-mock",
    name: "Structured Moore Machine",
    initialState: "Q1",
    currentState: "Q1",
    acceptStates: [],
    states: [
      { id: "Q1", label: "Q1", kind: "initial", output: "0", description: "Automaton state Q1", breakpointTools: [] },
      { id: "Q2", label: "Q2", kind: "normal", output: "0", description: "Automaton state Q2", breakpointTools: [] },
    ],
    transitions: [{ id: "tr-1", from: "Q1", to: "Q2", event: "0", breakpoint: false }],
    mermaid: "",
    liveness: { deadlockFree: false, unreachableStates: [], sinkStates: ["Q2"] },
    stepCount: 0,
    frozen: false,
  },
};

const fakeUi = new Proxy(
  {},
  {
    get: (_target, prop) => (...args) => {
      const kind = String(prop);
      if (kind === "text") return { kind, content: args[0], props: args[1] || {}, children: [] };
      if (kind === "icon") return { kind, name: args[0], props: args[1] || {}, children: [] };
      if (kind === "col" || kind === "row" || kind === "box") return { kind, props: args[0] || {}, children: args[1] || [] };
      return { kind, props: args[0] || {}, children: [] };
    },
  },
);

const pluginApi = {
  defineWindow: (fn) => ({ fn }),
};

let moduleExports = null;
const moduleObject = { exports: {} };
const fakeRequire = (name) => {
  if (name === "@opencode/plugin") return pluginApi;
  if (name === "@opencode/ui") return fakeUi;
  throw new Error("unexpected require " + name);
};

const fakeTask = {
  spawn: (fn) => {
    fn();
    return {};
  },
  wait: () => new Promise(() => {}),
};

new Function("require", "module", "exports", "task", source)(fakeRequire, moduleObject, moduleObject.exports, fakeTask);
moduleExports = moduleObject.exports;
if (!moduleExports || typeof moduleExports.fn !== "function") throw new Error("plugin.defineWindow was not registered");

const nodeHas = (node, predicate) => {
  if (!node || typeof node !== "object") return false;
  if (predicate(node)) return true;
  if (Array.isArray(node.children)) return node.children.some((child) => nodeHas(child, predicate));
  return false;
};
const allText = (node, out = []) => {
  if (!node || typeof node !== "object") return out;
  if (node.kind === "text") out.push(String(node.content ?? ""));
  if (Array.isArray(node.children)) for (const child of node.children) allText(child, out);
  return out;
};
const findNodes = (node, predicate, out = []) => {
  if (!node || typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  if (Array.isArray(node.children)) for (const child of node.children) findNodes(child, predicate, out);
  return out;
};

let panelSpec = null;
let titlebarSpec = null;
const commands = [];
const ctx = {
  options: {},
  CreateSignal: () => makeSignal(),
  Disposing: makeSignal(),
  AddPanel: (spec) => {
    panelSpec = spec;
    return { Refresh() {} };
  },
  AddTitlebarItem: (spec) => {
    titlebarSpec = spec;
    return { Refresh() {} };
  },
  AddCommand: (spec) => {
    commands.push(spec);
    return { Refresh() {} };
  },
  GetService: (name) => {
    switch (name) {
      case "App":
        return { PluginDataDir: () => "C:/temp/moore-test", Version: "2.6.6" };
      case "Http":
        return {
          FetchAsync: async (req) => {
            state.httpCalls.push(req);
            if (req.url.endsWith("/api/health")) return { ok: true, status: 200, json: { ok: true, uptimeMs: 1000 } };
            if (req.url.includes("/api/harnesses/discover")) return { ok: true, status: 200, json: state.discovery };
            if (req.url.endsWith("/api/harnesses/debug/attach") && req.method === "POST") {
              const found = state.discovery.harnesses.find((h) => h.id === req.json.harnessId);
              state.attached = { harnessId: found.id, name: found.name, kind: found.kind, supported: found.supported, attachedAt: new Date().toISOString() };
              const automatonId = "aut-" + found.id;
              return {
                ok: true,
                status: 200,
                json: {
                  ok: true,
                  harnessId: found.id,
                  sessionId: "default",
                  automatonId: automatonId,
                  automaton: { automatonId: automatonId, name: "harness-session:" + found.id + ":default" },
                  created: true,
                  adapter: { harnessId: found.id, title: found.name, kind: found.kind },
                },
              };
            }
            if (req.url.endsWith("/api/harnesses/detach")) {
              state.attached = null;
              return { ok: true, status: 200, json: { ok: true, attached: null } };
            }
            if (req.url.endsWith("/api/moore/options")) return { ok: true, status: 200, json: { ok: true, options: state.builderOptions } };
            if (req.url.endsWith("/api/automaton/list")) return { ok: true, status: 200, json: { ok: true, active: state.activeAutomaton, frames: [], causalCutSeq: 1 } };
            if (req.url.endsWith("/api/reverse/dispatch") && req.method === "POST") return { ok: true, status: 200, json: { ok: true, dispatched: req.json } };
            if (req.url.endsWith("/api/automaton/compile-definition") && req.method === "POST") {
              const body = req.json || {};
              state.compileCalls.push(body);
              const states = Array.isArray(body.states) ? body.states : [];
              const aut = {
                automatonId: "aut-mock-" + state.compileCalls.length,
                name: body.name || "Structured Moore Machine",
                initialState: (states[0] && states[0].id) || "Q1",
                currentState: (states[0] && states[0].id) || "Q1",
                acceptStates: states.filter((s) => s.kind === "accept").map((s) => s.id),
                states: states.map((s) => ({ id: s.id, label: s.label || s.id, kind: s.kind, output: s.output, description: s.description || "mock state", breakpointTools: s.breakpointTools || [] })),
                transitions: (Array.isArray(body.transitions) ? body.transitions : []).map((t, i) => ({ id: "tr-" + (i + 1), from: t.from, to: t.to, event: t.event, ...(t.guard ? { guard: t.guard } : {}), ...(t.action ? { action: t.action } : {}), breakpoint: Boolean(t.breakpoint) })),
                mermaid: "",
                liveness: { deadlockFree: true, unreachableStates: [], sinkStates: [] },
                stepCount: 0,
                frozen: false,
              };
              return { ok: true, status: 201, json: { ok: true, automaton: aut, origin: "ui", frames: [] } };
            }
            return { ok: false, status: 404, json: { ok: false }, error: "not found" };
          },
        };
      case "System":
        return { OpenExternal: (url) => state.external.push(url) };
      case "Theme": {
        const changed = makeSignal();
        return {
          Scheme: () => state.scheme,
          IsDark: () => state.scheme === "dark",
          SetScheme: (scheme) => {
            state.scheme = scheme;
            changed.Fire();
          },
          Changed: changed,
        };
      }
      case "Toast":
        return {
          Info: (title, desc) => state.toasts.push(["info", title, desc]),
          Success: (title, desc) => state.toasts.push(["success", title, desc]),
          Error: (title, desc) => state.toasts.push(["error", title, desc]),
        };
      case "Layout":
        return {
          TogglePanel: () => { state.layoutToggles += 1; },
          OpenPanel: (key) => state.openedPanels.push(key),
        };
      case "Embeds": {
        const changed = makeSignal();
        return {
          Available: () => true,
          CreateAsync: async (opts) => {
            const id = "embed-" + ++state.embedCounter;
            state.embeds.set(id, opts.url);
            return id;
          },
          Navigate: (id, url) => {
            state.navigates.push({ id, url });
            state.embeds.set(id, url);
          },
          Reload: () => {},
          Close: (id) => state.embeds.delete(id),
          Changed: changed,
        };
      }
      default:
        throw new Error("unknown service " + name);
    }
  },
};

const registered = moduleExports.fn(ctx);
if (!panelSpec || !titlebarSpec || commands.length === 0) throw new Error("expected panel, titlebar item and command");
if (panelSpec.id !== "main") throw new Error("unexpected panel id " + panelSpec.id);
if (!/zero chat/i.test(panelSpec.description) || !panelSpec.description.includes("embed=canvas-stage") || !panelSpec.description.includes("panels=1")) {
  throw new Error("panel description should document zero-chat Graph-replaces-chat contract: " + panelSpec.description);
}
if (!titlebarSpec.show()) throw new Error("titlebar item show() returned nothing");

const view = {
  dark: false,
  Handler: (fn) => fn,
  Memo: (_key, _version, factory) => factory(),
};
const props = { sessionId: "ses_test", directory: "C:/temp", active: true, placement: "side", width: 480, height: 800 };

let tree = panelSpec.render(view, props);
await new Promise((resolve) => setTimeout(resolve, 30));
tree = panelSpec.render(view, props);
const texts = allText(tree);
const joined = texts.join(" | ");
if (!texts.some((t) => t.includes("Moore Automata"))) throw new Error("missing Moore Automata title: " + joined);
if (!texts.some((t) => t.includes("detected"))) throw new Error("missing discovery summary: " + joined);
if (!state.embeds.size) throw new Error("no embeds were created");
if (state.embeds.size !== 1) throw new Error("expected lazy remote embed (only canvas initially), got " + state.embeds.size);
if (![...state.embeds.values()][0].includes("embed=canvas-stage")) throw new Error("initial embed should be canvas-stage");
if (state.httpCalls.some((c) => c.url.endsWith("/api/harnesses/attach"))) {
  throw new Error("dead /api/harnesses/attach endpoint should not be called");
}
if (state.httpCalls.some((c) => c.url.endsWith("/api/moore/options") || c.url.endsWith("/api/automaton/list"))) {
  throw new Error("builder options/automaton should not be fetched on initial canvas tab");
}

const actions = [];
actions.push({
  step: "canvas embed created lazily (no remote, no redundant attach/builder fetches)",
  embeds: [...state.embeds.entries()].map(([id, url]) => id + "=" + url),
  online: texts.includes("Online"),
  initialHttpCount: state.httpCalls.length,
});

const tabsNode = findNodes(tree, (n) => n.kind === "tabs")[0];
if (!tabsNode) throw new Error("missing tabs node");
tabsNode.props.onChange({ value: "harnesses" });
tree = panelSpec.render(view, props);
const harnessTexts = allText(tree).join(" | ");
if (!harnessTexts.includes("GitHub Copilot CLI")) throw new Error("harnesses view missing unsupported harness");
if (!harnessTexts.includes("OpenCode (GUI)")) throw new Error("harnesses view missing supported harness");
if (!harnessTexts.includes("Capabilities:")) throw new Error("harnesses view missing capability mapping");
const harnessNodes = findNodes(tree, (n) => typeof n.props.key === "string" && n.props.key.startsWith("ma-harness-"));
const unsupportedNode = harnessNodes.find((n) => n.props.key === "ma-harness-copilot-cli");
if (!unsupportedNode) throw new Error("missing unsupported harness card");
if (unsupportedNode.props.border !== "status-danger") throw new Error("unsupported harness card is not red");
const unsupportedName = findNodes(unsupportedNode, (n) => n.kind === "text" && String(n.content).includes("GitHub Copilot CLI"))[0];
if (!unsupportedName || unsupportedName.props.color !== "status-danger") throw new Error("unsupported harness name is not red");
actions.push({ step: "harnesses view red unsupported card", border: unsupportedNode.props.border, nameColor: unsupportedName.props.color });

const selectNode = findNodes(tree, (n) => n.kind === "select")[0];
if (!selectNode) throw new Error("missing Attach select");
if (!selectNode.props.options.some((o) => o.label.startsWith("Unsupported · "))) throw new Error("unsupported option not labelled");
selectNode.props.onChange({ value: "opencode-gui" });
await new Promise((resolve) => setTimeout(resolve, 20));
const attachPost = state.httpCalls.find((c) => c.method === "POST" && c.url.endsWith("/api/harnesses/debug/attach"));
if (!attachPost || attachPost.json.harnessId !== "opencode-gui") throw new Error("debug attach POST not sent for supported harness");
if (state.httpCalls.some((c) => c.url.endsWith("/api/harnesses/attach"))) throw new Error("dead /api/harnesses/attach endpoint was called");
actions.push({ step: "attach supported via debug endpoint", post: attachPost.json });

const postsBefore = state.httpCalls.filter((c) => c.method === "POST").length;
tree = panelSpec.render(view, props);
const select2 = findNodes(tree, (n) => n.kind === "select")[0];
select2.props.onChange({ value: "copilot-cli" });
await new Promise((resolve) => setTimeout(resolve, 20));
const postsAfter = state.httpCalls.filter((c) => c.method === "POST").length;
if (postsAfter !== postsBefore) throw new Error("unsupported harness attach should be blocked");
if (!state.toasts.some((t) => t[0] === "error" && /Unsupported harness/.test(t[1]))) throw new Error("missing unsupported toast");
actions.push({ step: "unsupported attach blocked", toasts: state.toasts.slice(-1) });

const sectionButtons = findNodes(tree, (n) => n.kind === "button");
const openPanels = [];
for (const label of ["Review", "Orchestrators", "Terminal"]) {
  const btn = sectionButtons.find((b) => b.props.text === label);
  if (!btn) throw new Error("missing section button " + label);
  btn.props.onPress({});
}
const popoutBtn = findNodes(tree, (n) => n.kind === "button" && n.props.key === "ma-popout-graph")[0];
if (!popoutBtn) throw new Error("missing Pop-out Graph button");
popoutBtn.props.onPress({});
if (!state.external.some((u) => u.includes("/?panels=1"))) {
  throw new Error("Pop-out Graph button should open full 1-panel graph URL (/?panels=1), got " + JSON.stringify(state.external));
}
actions.push({ step: "section buttons + popout main graph", openedPanels: state.openedPanels, external: state.external });

const navCountBeforeTheme = state.navigates.length;
const labels = [];
for (let i = 0; i < 3; i++) {
  const viewSpec = titlebarSpec.show();
  labels.push(viewSpec.label + ":" + state.scheme);
  titlebarSpec.run();
}
await new Promise((resolve) => setTimeout(resolve, 20));
if (state.navigates.length !== navCountBeforeTheme) {
  throw new Error("Theme.Changed should dispatch ui.theme.set instead of calling Embeds.Navigate");
}
const themeDispatches = state.httpCalls.filter((c) => c.url.endsWith("/api/reverse/dispatch") && c.json && c.json.verb === "ui.theme.set");
if (themeDispatches.length !== 3) {
  throw new Error("expected 3 ui.theme.set dispatches on theme cycle, got " + themeDispatches.length);
}
if (!themeDispatches.every((c) => c.json.origin === "ui")) {
  throw new Error("ui.theme.set dispatches must carry origin: \"ui\"");
}
actions.push({ step: "theme cycle via ui.theme.set (no Embeds.Navigate)", labels, finalScheme: state.scheme, themeDispatches: themeDispatches.length });
if (state.scheme !== "system") throw new Error("theme cycle did not return to system by default");

tabsNode.props.onChange({ value: "remote" });
await new Promise((resolve) => setTimeout(resolve, 20));
if (state.embeds.size !== 2) throw new Error("remote embed should be created lazily when switching to remote tab");
actions.push({ step: "remote embed created on tab switch", embeds: [...state.embeds.entries()].map(([id, url]) => id + "=" + url) });

const extButton = findNodes(tree, (n) => n.kind === "button" && n.props.text === "Open in new tab")[0];
if (!extButton) throw new Error("missing open-in-new-tab button");
extButton.props.onPress({});
if (!state.external.some((u) => u.includes("/?panels=2&theme="))) {
  throw new Error("Open in new tab should propagate &theme=, got " + JSON.stringify(state.external));
}
actions.push({ step: "open external", urls: state.external });

tabsNode.props.onChange({ value: "builder" });
await new Promise((resolve) => setTimeout(resolve, 25));
tree = panelSpec.render(view, props);
const builderTexts = allText(tree).join(" | ");
if (!findNodes(tree, (n) => n.kind === "button" && n.props.key === "ma-builder-add-state").length) throw new Error("builder view missing Add State button");
if (!findNodes(tree, (n) => n.kind === "button" && n.props.key === "ma-builder-add-transition").length) throw new Error("builder view missing Add Transition button");
if (findNodes(tree, (n) => n.kind === "input").length !== 0) throw new Error("builder view must not contain free-text inputs");
const stateIdSelect = findNodes(tree, (n) => n.kind === "select" && n.props.key === "ma-builder-state-id")[0];
if (!stateIdSelect) throw new Error("missing builder state select");
if (!stateIdSelect.props.options.some((o) => o.value === "Q3")) throw new Error("builder state select missing enumerated Q3");
if (stateIdSelect.props.options.some((o) => o.value === "Q1")) throw new Error("builder state select should filter existing states");
stateIdSelect.props.onChange({ value: "Q3" });
tree = panelSpec.render(view, props);
const addStateBtn = findNodes(tree, (n) => n.kind === "button" && n.props.key === "ma-builder-add-state")[0];
if (!addStateBtn) throw new Error("missing builder add state button");
// Double-press while a compile is in flight must be coalesced by the builderBusy mutex.
addStateBtn.props.onPress({});
addStateBtn.props.onPress({});
await new Promise((resolve) => setTimeout(resolve, 25));
const addStateCall = state.compileCalls.find((c) => (c.states || []).some((s) => s.id === "Q3"));
if (!addStateCall) throw new Error("builder add state did not POST compile-definition with enumerated Q3");
if (state.compileCalls.filter((c) => (c.states || []).some((s) => s.id === "Q3")).length !== 1) {
  throw new Error("double-press Add State should be coalesced by builderBusy mutex");
}
if (!state.compileCalls.every((c) => c.name === "Structured Moore Machine" && c.machineKind === "moore")) throw new Error("builder posted values outside enumerated options");
tree = panelSpec.render(view, props);
const addTrBtn = findNodes(tree, (n) => n.kind === "button" && n.props.key === "ma-builder-add-transition")[0];
if (!addTrBtn) throw new Error("missing builder add transition button");
addTrBtn.props.onPress({});
await new Promise((resolve) => setTimeout(resolve, 25));
if (state.compileCalls.length < 2) throw new Error("builder add transition did not POST compile-definition");
const lastCall = state.compileCalls[state.compileCalls.length - 1];
if (lastCall.initialState !== "Q1") throw new Error("builderDefinition did not preserve initialState: " + JSON.stringify(lastCall.initialState));
if (!lastCall.transitions.some((t) => t.from === "Q1" && t.to === "Q3")) throw new Error("builder transition not present in POST: " + JSON.stringify(lastCall.transitions));
const compileCountBeforeDup = state.compileCalls.length;
addTrBtn.props.onPress({});
await new Promise((resolve) => setTimeout(resolve, 20));
if (state.compileCalls.length !== compileCountBeforeDup) throw new Error("duplicate transition should be blocked on builder add");
actions.push({ step: "builder enumerated controls + initialState + dup guard", compileCalls: state.compileCalls.length, initialState: lastCall.initialState, states: lastCall.states.map((s) => s.id), transitions: lastCall.transitions });

// Verify offline non-looping error handling + single Retry button (no duplicate Reload)
const offlineCalls = [];
let offlinePanelSpec = null;
const offlineMod = { exports: {} };
new Function("require", "module", "exports", "task", source)(fakeRequire, offlineMod, offlineMod.exports, {
  spawn: (fn) => { fn(); return {}; },
  delay: () => ({ cancel() {} }),
  cancel: () => {},
  wait: () => new Promise(() => {}),
});
offlineMod.exports.fn({
  options: {},
  CreateSignal: () => makeSignal(),
  Disposing: makeSignal(),
  AddPanel: (spec) => { offlinePanelSpec = spec; return { Refresh() {} }; },
  AddTitlebarItem: () => ({ Refresh() {} }),
  AddCommand: () => ({ Refresh() {} }),
  GetService: (name) => {
    if (name === "Http") {
      return {
        FetchAsync: async (req) => {
          offlineCalls.push(req.url);
          return { ok: false, status: 0, error: "ECONNREFUSED" };
        },
      };
    }
    if (name === "Embeds") return { Available: () => false, Changed: makeSignal() };
    if (name === "Theme") return { Scheme: () => "light", IsDark: () => false, Changed: makeSignal() };
    if (name === "Toast") return { Info() {}, Success() {}, Error() {} };
    if (name === "Layout") return { TogglePanel() {}, OpenPanel() {} };
    if (name === "System") return { OpenExternal() {} };
    if (name === "App") return { PluginDataDir: () => "C:/temp", Version: "2.6.6" };
    return {};
  },
});
let offlineTree = offlinePanelSpec.render(view, props);
await new Promise((resolve) => setTimeout(resolve, 25));
offlineTree = offlinePanelSpec.render(view, props);
await new Promise((resolve) => setTimeout(resolve, 25));
offlineTree = offlinePanelSpec.render(view, props);
await new Promise((resolve) => setTimeout(resolve, 25));
if (offlineCalls.length !== 2) {
  throw new Error("expected exactly 2 one-shot offline HTTP calls (health + discover), got " + offlineCalls.length + ": " + JSON.stringify(offlineCalls));
}
const embedPlaceholder = findNodes(offlineTree, (n) => n.props && n.props.key === "ma-embed-placeholder-canvas")[0];
if (!embedPlaceholder) throw new Error("missing offline embed placeholder");
const placeholderButtons = findNodes(embedPlaceholder, (n) => n.kind === "button");
if (placeholderButtons.length !== 1 || placeholderButtons[0].props.text !== "Retry") {
  throw new Error("embedBody placeholder should render only one Retry button, got " + JSON.stringify(placeholderButtons.map((b) => b.props.text)));
}
actions.push({ step: "offline non-looping error + single Retry button", offlineHttpCalls: offlineCalls.length });

// Verify Builder tab cold-start race (loads immediately while discovery is in flight),
// AddCommand("open") lazy embed respect for activeView, and auto-refresh cancel on blur/hide.
let resolveSlowDiscovery = null;
const slowDiscoveryPromise = new Promise((resolve) => { resolveSlowDiscovery = resolve; });
const raceCalls = [];
const raceEmbeds = [];
const raceTimers = [];
let racePanelSpec = null;
let raceOpenCmd = null;
const raceFocusSignal = makeSignal();
const raceVisibilitySignal = makeSignal();
const raceMod = { exports: {} };
new Function("require", "module", "exports", "task", source)(fakeRequire, raceMod, raceMod.exports, {
  spawn: (fn) => { fn(); return {}; },
  delay: (secs, fn) => {
    const handle = { secs, fn, cancelled: false, cancel() { this.cancelled = true; } };
    raceTimers.push(handle);
    return handle;
  },
  cancel: (handle) => {
    if (handle && typeof handle.cancel === "function") handle.cancel();
  },
  wait: () => new Promise(() => {}),
});
raceMod.exports.fn({
  options: {},
  CreateSignal: () => makeSignal(),
  Disposing: makeSignal(),
  FocusChanged: raceFocusSignal,
  AddPanel: (spec) => { racePanelSpec = spec; return { Refresh() {} }; },
  AddTitlebarItem: () => ({ Refresh() {} }),
  AddCommand: (cmd) => { if (cmd.id === "open") raceOpenCmd = cmd; return { Refresh() {} }; },
  GetService: (name) => {
    if (name === "Http") {
      return {
        FetchAsync: async (req) => {
          raceCalls.push(req.url);
          if (req.url.includes("/api/harnesses/discover")) return slowDiscoveryPromise;
          if (req.url.endsWith("/api/health")) return { ok: true, status: 200, json: { ok: true } };
          if (req.url.endsWith("/api/moore/options")) return { ok: true, status: 200, json: { ok: true, options: state.builderOptions } };
          if (req.url.endsWith("/api/automaton/list")) return { ok: true, status: 200, json: { ok: true, active: state.activeAutomaton, frames: [] } };
          return { ok: false, status: 404, error: "not found" };
        },
      };
    }
    if (name === "Embeds") {
      return {
        Available: () => true,
        CreateAsync: async (opts) => { raceEmbeds.push(opts.url); return "race-embed-" + raceEmbeds.length; },
        Navigate: () => {},
        Reload: () => {},
        Close: () => {},
        Changed: makeSignal(),
      };
    }
    if (name === "App") return { PluginDataDir: () => "C:/temp", Version: "2.6.6", VisibilityChanged: raceVisibilitySignal };
    if (name === "Theme") return { Scheme: () => "light", IsDark: () => false, Changed: makeSignal() };
    if (name === "Toast") return { Info() {}, Success() {}, Error() {} };
    if (name === "Layout") return { TogglePanel() {}, OpenPanel() {} };
    if (name === "System") return { OpenExternal() {} };
    return {};
  },
});
// Trigger initial render (discovery stays pending)
let raceTree = racePanelSpec.render(view, props);
await new Promise((resolve) => setTimeout(resolve, 15));
if (raceTimers.length !== 1) throw new Error("expected 1 auto-refresh timer scheduled on startup, got " + raceTimers.length);
if (!(raceTimers[0].secs > 0 && raceTimers[0].secs < 20)) {
  throw new Error("auto-refresh interval must be below the 20s discovery cache TTL, got " + raceTimers[0].secs);
}
const raceTabs = findNodes(raceTree, (n) => n.kind === "tabs")[0];
if (!raceTabs) throw new Error("race test missing tabs node");
// Switch to Builder WHILE discovery is still in flight
raceTabs.props.onChange({ value: "builder" });
await new Promise((resolve) => setTimeout(resolve, 25));
raceTree = racePanelSpec.render(view, props);
if (!raceCalls.some((u) => u.endsWith("/api/moore/options"))) throw new Error("Builder tab did not fetch /api/moore/options while discovery was in flight");
if (!raceCalls.some((u) => u.endsWith("/api/automaton/list"))) throw new Error("Builder tab did not fetch /api/automaton/list while discovery was in flight");
if (!findNodes(raceTree, (n) => n.kind === "button" && n.props.key === "ma-builder-add-state").length) {
  throw new Error("Builder tab did not render builderOptions immediately while discovery was still in flight");
}
// AddCommand("open") while activeView === "builder" must NOT create another embed
const embedsBeforeOpen = raceEmbeds.length;
raceOpenCmd.run();
await new Promise((resolve) => setTimeout(resolve, 15));
if (raceEmbeds.length !== embedsBeforeOpen) {
  throw new Error("AddCommand(open) should not eagerly create canvas embed when activeView is builder");
}
// Blur & hide should cancel pending autoRefreshHandle; focus & show should reschedule
const focusMod = { exports: {} };
let focusCb = null;
let visCb = null;
const timerHandles = [];
let panelSpec2 = null;
let focusOpenCmd = null;
new Function("require", "module", "exports", "task", source)(fakeRequire, focusMod, focusMod.exports, {
  spawn: (fn) => { fn(); return {}; },
  delay: (_secs, fn) => {
    const h = { fn, cancelled: false, cancel() { this.cancelled = true; } };
    timerHandles.push(h);
    return h;
  },
  cancel: (h) => { if (h && h.cancel) h.cancel(); },
  wait: () => new Promise(() => {}),
});
focusMod.exports.fn({
  options: {},
  CreateSignal: () => makeSignal(),
  Disposing: makeSignal(),
  FocusChanged: { Connect: (fn) => { focusCb = fn; return { Disconnect() {} }; } },
  AddPanel: (spec) => { panelSpec2 = spec; return { Refresh() {} }; },
  AddTitlebarItem: () => ({ Refresh() {} }),
  AddCommand: (cmd) => { if (cmd.id === "open") focusOpenCmd = cmd; return { Refresh() {} }; },
  GetService: (name) => {
    if (name === "Http") return { FetchAsync: async () => ({ ok: true, status: 200, json: { ok: true, harnesses: [] } }) };
    if (name === "Embeds") return { Available: () => true, CreateAsync: async () => "e2", Navigate() {}, Close() {}, Changed: makeSignal() };
    if (name === "App") return { PluginDataDir: () => "C:/temp", Version: "2.6.6", VisibilityChanged: { Connect: (fn) => { visCb = fn; return { Disconnect() {} }; } } };
    if (name === "Theme") return { Scheme: () => "light", IsDark: () => false, Changed: makeSignal() };
    if (name === "Toast") return { Info() {}, Success() {}, Error() {} };
    if (name === "Layout") return { TogglePanel() {}, OpenPanel() {} };
    if (name === "System") return { OpenExternal() {} };
    return {};
  },
});
panelSpec2.render(view, props);
await new Promise((resolve) => setTimeout(resolve, 15));
if (timerHandles.length !== 1 || timerHandles[0].cancelled) throw new Error("expected active auto-refresh timer before blur");
focusCb(false);
if (!timerHandles[0].cancelled) throw new Error("FocusChanged(false) did not cancel auto-refresh timer");
focusCb(true);
if (timerHandles.length !== 2 || timerHandles[1].cancelled) throw new Error("FocusChanged(true) did not reschedule auto-refresh timer");
visCb(false);
if (!timerHandles[1].cancelled) throw new Error("VisibilityChanged(false) did not cancel auto-refresh timer");
visCb(true);
if (timerHandles.length !== 3 || timerHandles[2].cancelled) throw new Error("VisibilityChanged(true) did not reschedule auto-refresh timer");
// Toggling the panel closed must stop auto-refresh polling and must not reschedule on focus/visibility.
if (!focusOpenCmd) throw new Error("missing open command in focus test");
focusOpenCmd.run();
await new Promise((resolve) => setTimeout(resolve, 15));
if (!timerHandles[2].cancelled) throw new Error("closing the panel via TogglePanel did not cancel auto-refresh timer");
const closedTimerCount = timerHandles.length;
focusCb(true);
visCb(true);
await new Promise((resolve) => setTimeout(resolve, 15));
if (timerHandles.length !== closedTimerCount) throw new Error("closed panel must not schedule auto-refresh on focus/visibility");
// Re-opening the panel resumes auto-refresh scheduling.
focusOpenCmd.run();
await new Promise((resolve) => setTimeout(resolve, 15));
if (timerHandles.length !== closedTimerCount + 1 || timerHandles[closedTimerCount].cancelled) {
  throw new Error("re-opening the panel should schedule a fresh auto-refresh timer");
}
// Release slow discovery promise cleanly
resolveSlowDiscovery({ ok: true, status: 200, json: state.discovery });
await new Promise((resolve) => setTimeout(resolve, 15));
actions.push({ step: "builder cold-start race + AddCommand lazy embed + blur/hide timer cancel + closed-panel polling stop", raceCalls: raceCalls.length, timerTransitions: timerHandles.length });

console.log(JSON.stringify({ ok: true, actions, textCount: texts.length }, null, 2));
