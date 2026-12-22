import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compileColangToSm } from "../../../colang/src/index.ts";

const PUBLIC_DIR = join(import.meta.dir, "..", "public");
const readPublic = (name: string) => readFileSync(join(PUBLIC_DIR, name), "utf8").replace(/\r\n/g, "\n");

const HOLLOW_CSS = readPublic("hollow-shell.css");
const HOLLOW_JS = readPublic("hollow-shell.js");
const HOLLOW_CANVAS = readPublic("hollow-canvas.js");

function loadHollowCanvasExports(): any {
  const win: any = {
    MooreCanvas: {
      render() {},
      getMooreMeta() {},
      resetLayout() {},
    },
  };
  new Function("window", "document", HOLLOW_CANVAS)(win, {});
  return win.MooreCanvas;
}

describe("Issue #99 Hollow Shell semantic tokens and ghost de-boxing", () => {
  test("light parchment overrides semantic danger/warn/success/purple tokens and ochre state stroke", () => {
    expect(HOLLOW_CSS).toContain("--success-border: rgba(42, 92, 69, 0.35);");
    expect(HOLLOW_CSS).toContain("--danger: #8A2D46;");
    expect(HOLLOW_CSS).toContain("--danger-solid: #9C3A53;");
    expect(HOLLOW_CSS).toContain("--danger-bg: #F2DCE1;");
    expect(HOLLOW_CSS).toContain("--danger-border: rgba(156, 58, 83, 0.42);");
    expect(HOLLOW_CSS).toContain("--warn: #7A4F1C;");
    expect(HOLLOW_CSS).toContain("--warn-bg: #F4E4C8;");
    expect(HOLLOW_CSS).toContain("--warn-border: rgba(130, 78, 25, 0.40);");
    expect(HOLLOW_CSS).toContain("--purple: #6B3E73;");
    expect(HOLLOW_CSS).toContain("--state-normal-stroke: #824E19;");
  });

  test("dark study overrides semantic tokens and boosts hatch alpha to >= 0.20", () => {
    expect(HOLLOW_CSS).toContain("--success-border: rgba(110, 178, 146, 0.38);");
    expect(HOLLOW_CSS).toContain("--danger: #E89BAE;");
    expect(HOLLOW_CSS).toContain("--danger-solid: #D97A92;");
    expect(HOLLOW_CSS).toContain("--danger-bg: #3D242B;");
    expect(HOLLOW_CSS).toContain("--danger-border: rgba(217, 130, 153, 0.45);");
    expect(HOLLOW_CSS).toContain("--warn: #E2B474;");
    expect(HOLLOW_CSS).toContain("--warn-bg: #392E1F;");
    expect(HOLLOW_CSS).toContain("--warn-border: rgba(207, 161, 99, 0.42);");
    expect(HOLLOW_CSS).toContain("--purple: #CDA6D9;");
    expect(HOLLOW_CSS).toContain("--hatch-stroke: rgba(237, 232, 222, 0.20);");
    const alphaMatch = HOLLOW_CSS.match(/--hatch-stroke:\s*rgba\(237,\s*232,\s*222,\s*([0-9.]+)\)/);
    expect(alphaMatch).not.toBeNull();
    expect(Number(alphaMatch![1])).toBeGreaterThanOrEqual(0.2);
  });

  test("secondary/utility buttons use ghost borders at rest", () => {
    for (const snippet of [
      "border: 1px solid transparent;",
      "background: transparent;",
      "html[data-shell=\"hollow\"] .btn {",
      "html[data-shell=\"hollow\"] .hs-c4-btn {",
      "html[data-shell=\"hollow\"] .hs-c4-crumb {",
    ]) {
      expect(HOLLOW_CSS).toContain(snippet);
    }
    const btnBlock = HOLLOW_CSS.slice(
      HOLLOW_CSS.indexOf('html[data-shell="hollow"] .btn {'),
      HOLLOW_CSS.indexOf('html[data-shell="hollow"] .btn:hover'),
    );
    expect(btnBlock).toContain("border: 1px solid transparent;");
    expect(btnBlock).toContain("background: transparent;");
  });

  test("zero chat composer or fake session feed; Moore Graph dominates center workspace with collapsible Right Side Panel", () => {
    for (const forbidden of [
      "hs-composer",
      "hs-composer-input",
      "tab-sessions",
      "panel-sessions",
      "hs-session-card",
      "hs-reply-btn",
      "Start a new Session",
    ]) {
      expect(HOLLOW_JS).not.toContain(forbidden);
      expect(HOLLOW_CSS).not.toContain(forbidden);
    }
    expect(HOLLOW_CSS).toContain("flex: 1 1 0%;");
    expect(HOLLOW_CSS).toContain("flex: 0 0 360px;");
    expect(HOLLOW_CSS).toContain("max-width: 380px;");
    expect(HOLLOW_CSS).toContain("max-width: none;");
    expect(HOLLOW_CSS).toContain("html[data-shell=\"hollow\"] .control-cluster:empty {");
    expect(HOLLOW_CSS).toContain("position: fixed;");
    expect(HOLLOW_JS).toContain("document.body.appendChild(overflowMenuEl);");
    expect(HOLLOW_JS).toContain('document.getElementById("btn-icon-debug")');
    expect(HOLLOW_JS).toContain('className: "hs-threads-wrap"');
    expect(HOLLOW_JS).toContain("mountSidePanelFrame");
    expect(HOLLOW_JS).toContain('id: "hs-sidepanel-close"');
    expect(HOLLOW_JS).toContain("Moore Automata Side Panel");
    expect(HOLLOW_JS).toContain('id: "hs-single-sidepanel"');
  });
});

describe("Issue #99 two-band chrome, C4 hygiene, transition table and SVG polish", () => {
  test("Band 1/Band 2 consolidation, all 4 visible transport icons, and #134 Side Panel bundling", () => {
    expect(HOLLOW_JS).toContain('id: "hs-topstrip"');
    expect(HOLLOW_JS).toContain('id: "hs-band2-author"');
    expect(HOLLOW_JS).toContain("hs-band2-exec");
    expect(HOLLOW_JS).toContain('id: "hs-btn-more"');
    expect(HOLLOW_JS).toContain('id: "hs-overflow-menu"');
    expect(HOLLOW_JS).not.toContain('id: "hs-author-toggle-bar"');
    expect(HOLLOW_JS).not.toContain("className: \"hs-author-toggle-bar\"");
    // #134 Focus #2: all 4 debugger transport icons stay visible in #canvas-panel header
    expect(HOLLOW_JS).toContain("hs-transport-group");
    for (const id of ["btn-icon-record", "btn-icon-pause", "btn-icon-debug", "btn-icon-run"]) {
      expect(HOLLOW_JS).toContain(`"${id}"`);
    }
    expect(HOLLOW_CSS).toContain('html[data-shell="hollow"] .hs-transport-group .btn-icon-svg {');
    const pauseRuleIdx = HOLLOW_CSS.indexOf('html[data-shell="hollow"] #btn-icon-pause');
    const runRuleIdx = HOLLOW_CSS.indexOf('html[data-shell="hollow"] #btn-icon-run');
    expect(pauseRuleIdx).toBeGreaterThan(-1);
    expect(runRuleIdx).toBeGreaterThan(-1);
    expect(HOLLOW_CSS.slice(pauseRuleIdx, pauseRuleIdx + 90)).not.toContain("display: none");
    expect(HOLLOW_CSS.slice(runRuleIdx, runRuleIdx + 90)).not.toContain("display: none");
    expect(HOLLOW_JS).toContain("stopImmediatePropagation()");
    expect(HOLLOW_JS).toContain('"Copied State spec"');
    expect(HOLLOW_JS).toContain("state.selectedSavedName");
    expect(HOLLOW_JS).toContain('"saved-" + idx + "-" + slug');
    expect(HOLLOW_JS).toContain('role: "presentation"');
    // #134 Author & Build tab with outer Authoring group container + unified grouped machine flyout
    expect(HOLLOW_JS).toContain('id: "tab-build"');
    expect(HOLLOW_JS).toContain('id: "panel-build"');
    expect(HOLLOW_JS).toContain('id: "hs-machine-selector"');
    expect(HOLLOW_JS).toContain("document.body.appendChild(machineFlyoutEl);");
    expect(HOLLOW_JS).toContain('"Deterministic"');
    expect(HOLLOW_JS).toContain('"Non-Deterministic"');
    expect(HOLLOW_JS).toContain('"Turing"');
    expect(HOLLOW_JS).toContain('"Saved / Live"');
    expect(HOLLOW_JS).toContain("hs-sp-outer-group");
    expect(HOLLOW_JS).toContain("hs-group-machine");
    expect(HOLLOW_JS).toContain("hs-group-structure");
    expect(HOLLOW_JS).toContain("hs-group-canvas");
    // #134 Strict OpenCode styling: zero 999px pills on Hollow Shell chrome
    expect(HOLLOW_CSS).not.toContain("border-radius: 999px");
    expect(HOLLOW_CSS).toContain('html[data-shell="hollow"] #preset-chips {\n  display: none !important;\n}');
    expect(HOLLOW_CSS).toContain('html[data-shell="hollow"] .stepper-dock {');
    expect(HOLLOW_CSS).toContain('html[data-shell="hollow"] #time-travel-bar .chip[aria-current="step"]');
    expect(HOLLOW_CSS).toContain('html[data-shell="hollow"] .liveness-badge::before');
    expect(HOLLOW_CSS).toContain("min-height: max(580px, calc(100vh - 154px));");
    expect(HOLLOW_JS).toContain('"State · Moore Colang"');
    expect(HOLLOW_JS).toContain('"Copy State"');
  });

  test("C4 zoom-out hides canvas toolbar, demotes Attach, keeps Jump to Active primary and drops per-card D0 pill", () => {
    expect(HOLLOW_JS).toContain("if (canvasToolbar) canvasToolbar.hidden = !state.c4ZoomedIntoAutomaton;");
    const attachBlock = HOLLOW_JS.slice(
      HOLLOW_JS.indexOf('"data-testid": "hs-c4-attach-"'),
      HOLLOW_JS.indexOf('text: "Attach"'),
    );
    expect(attachBlock).not.toContain("btn-primary");
    const jumpIdx = HOLLOW_JS.indexOf('text: "Jump to Active"');
    expect(jumpIdx).toBeGreaterThan(-1);
    const jumpBlock = HOLLOW_JS.slice(Math.max(0, jumpIdx - 120), jumpIdx + 60);
    expect(jumpBlock).toContain('className: "btn btn-sm btn-primary"');
    expect(HOLLOW_JS).not.toContain('text: "Orchestrator · D0"');
  });

  test("transition table pins first column and exposes parchment scroll fade", () => {
    expect(HOLLOW_CSS).toContain('html[data-shell="hollow"] #transition-table-wrap th:first-child,');
    expect(HOLLOW_CSS).toContain('html[data-shell="hollow"] #transition-table-wrap td:first-child {');
    expect(HOLLOW_CSS).toContain("position: sticky;");
    expect(HOLLOW_CSS).toContain("left: 0;");
    expect(HOLLOW_CSS).toContain("z-index: 1;");
    expect(HOLLOW_CSS).toContain("mask-image: linear-gradient(");
    expect(HOLLOW_JS).toContain("function updateScrollFades()");
    expect(HOLLOW_JS).toContain("hs-scrollable");
  });

  test("SVG solver has chord-aware labels, skip-edge bypass, half-pixel snap, tether, drag filter suppression and narrow micro-badge hiding", () => {
    const exports = loadHollowCanvasExports();
    const shortLabel = exports.shortLabel;
    expect(shortLabel("0123456789abcdef", 80)).toBe("0123456789abc…");
    expect(shortLabel("0123456789abcdef", 120)).toBe("0123456789abcdef");
    expect(shortLabel("0123456789abcdefgh", 205)).toBe("0123456789abcdefgh");
    expect(shortLabel("0123456789abcdefghij", 270)).toBe("0123456789abcdefghij");
    expect(shortLabel("0123456789abcdefghij", 80)).toBe("0123456789abc…");

    expect(HOLLOW_CANVAS).toContain("Math.abs(cTo - cFrom) >= 2");
    expect(HOLLOW_CANVAS).toContain("snapHalf");
    expect(HOLLOW_CANVAS).toContain('class: "svg-pill-tether"');
    expect(HOLLOW_CANVAS).toContain("displacement > 18");
    expect(HOLLOW_CANVAS).toContain('removeAttribute("filter")');
    expect(HOLLOW_CANVAS).toContain('setAttribute("filter", "url(#pencil-stroke)")');
    expect(HOLLOW_CSS).toContain('html[data-shell="hollow"] .svg-pill-tether {');
    expect(HOLLOW_CSS).toContain("@media (max-width: 640px)");
    expect(HOLLOW_CSS).toContain("html[data-shell=\"hollow\"] .svg-step-badge {");
  });

  test("Issue #123/#125 keep Threads=Slack channels, remove chat/composer/orchestrator slogans/tuple/Debugger Cockpit", () => {
    expect(HOLLOW_JS).not.toContain("Every Session is always an Orchestrator");
    expect(HOLLOW_JS).not.toContain("New Orchestrator Session");
    expect(HOLLOW_JS).not.toContain("(Q, Σ");
    expect(HOLLOW_JS).toContain("Threads (Slack channels)");
    expect(HOLLOW_JS).not.toContain("Expandable Slack threads (prompts/responses, agents, or orchestrators)");
    const appTracks = readPublic("app-tracks.js");
    expect(appTracks).not.toContain("Debugger Cockpit");
    const indexHtml = readPublic("index.html");
    for (const sideTab of ["tab-spec", "tab-omc", "tab-debug", "tab-xray"]) {
      expect(indexHtml).toContain(`id="${sideTab}"`);
    }
  });
});

function createMiniDom() {
  class MiniNode {
    nodeType = 1;
    parentNode: MiniNode | null = null;
    childNodes: MiniNode[] = [];
    attributes = new Map<string, string>();
    listeners = new Map<string, Array<{ fn: Function; capture: boolean }>>();
    dataset: Record<string, string> = {};
    className = "";
    hidden = false;
    value = "";
    disabled = false;
    type = "";
    tabIndex = 0;
    scrollWidth = 0;
    clientWidth = 0;
    scrollLeft = 0;
    tagName: string;
    private _text = "";
    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
    }
    get firstChild() { return this.childNodes[0] ?? null; }
    get textContent(): string {
      if (this.childNodes.length === 0) return this._text;
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(v: string) {
      this.childNodes = [];
      this._text = String(v ?? "");
    }
    get classList() {
      const self = this;
      const list = () => self.className.split(/\s+/).filter(Boolean);
      return {
        contains: (c: string) => list().includes(c),
        add: (c: string) => { const s = new Set(list()); s.add(c); self.className = [...s].join(" "); },
        remove: (c: string) => { self.className = list().filter((x) => x !== c).join(" "); },
      };
    }
    appendChild(ch: MiniNode) {
      if (ch.parentNode) ch.parentNode.removeChild(ch);
      ch.parentNode = this;
      this.childNodes.push(ch);
      return ch;
    }
    removeChild(ch: MiniNode) {
      const idx = this.childNodes.indexOf(ch);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        ch.parentNode = null;
      }
      return ch;
    }
    setAttribute(k: string, v: string) {
      const val = String(v);
      this.attributes.set(k, val);
      if (k === "class") this.className = val;
      if (k === "type") this.type = val;
      if (k === "hidden") this.hidden = true;
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        this.dataset[camel] = val;
      }
    }
    getAttribute(k: string) {
      if (k === "class") return this.className || null;
      if (k === "type") return this.type || null;
      return this.attributes.get(k) ?? null;
    }
    removeAttribute(k: string) {
      this.attributes.delete(k);
      if (k === "hidden") this.hidden = false;
    }
    contains(node: MiniNode | null): boolean {
      let cur: MiniNode | null = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    addEventListener(type: string, fn: Function, capture = false) {
      const list = this.listeners.get(type) ?? [];
      list.push({ fn, capture: Boolean(capture) });
      this.listeners.set(type, list);
    }
    matches(sel: string): boolean {
      const tid = /^\[data-testid="([^"]+)"\]$/.exec(sel);
      if (tid) return this.getAttribute("data-testid") === tid[1];
      if (sel === "[data-hs-cat]") return this.attributes.has("data-hs-cat");
      if (sel === "[data-hs-chevron]") return this.attributes.has("data-hs-chevron");
      if (sel === ".hs-machine-cat-btn") return this.classList.contains("hs-machine-cat-btn");
      if (sel === ".hs-machine-cat-list") return this.classList.contains("hs-machine-cat-list");
      if (sel === "button.cmdk-item") return this.tagName === "BUTTON" && this.classList.contains("cmdk-item");
      if (sel === 'select[aria-label="Hook command"]') return this.tagName === "SELECT" && this.getAttribute("aria-label") === "Hook command";
      if (sel === "button") return this.tagName === "BUTTON";
      return false;
    }
    querySelectorAll(sel: string): MiniNode[] {
      const out: MiniNode[] = [];
      const walk = (n: MiniNode) => {
        for (const ch of n.childNodes) {
          if (ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel: string): MiniNode | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    dispatch(type: string, extra: Record<string, any> = {}) {
      let stopped = false;
      let immediate = false;
      let defaultPrevented = false;
      const chain: MiniNode[] = [];
      let cur: MiniNode | null = this;
      while (cur) { chain.push(cur); cur = cur.parentNode; }
      const ev: any = {
        type,
        target: this,
        defaultPrevented: false,
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; immediate = true; },
        preventDefault() { defaultPrevented = true; ev.defaultPrevented = true; },
        composedPath() { return chain.slice(); },
        ...extra,
      };
      for (const n of [...chain].reverse()) {
        for (const l of n.listeners.get(type) ?? []) {
          if (!l.capture) continue;
          l.fn(ev);
          if (immediate) return ev;
        }
        if (stopped) return ev;
      }
      for (const n of chain) {
        for (const l of n.listeners.get(type) ?? []) {
          if (l.capture) continue;
          l.fn(ev);
          if (immediate) return ev;
        }
        if (stopped) return ev;
      }
      return ev;
    }
  }
  const byId = new Map<string, MiniNode>();
  const register = (id: string, tag = "div") => {
    const n = new MiniNode(tag);
    n.setAttribute("id", id);
    byId.set(id, n);
    return n;
  };
  const doc = {
    body: new MiniNode("body"),
    activeElement: null as MiniNode | null,
    createElement: (tag: string) => new MiniNode(tag),
    createTextNode: (t: string) => { const n = new MiniNode("#text"); n.textContent = t; return n; },
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelectorAll: (_sel: string) => [] as MiniNode[],
    addEventListener: (_t: string, _fn: Function, _c?: boolean) => {},
  };
  return { MiniNode, doc, byId, register };
}

function extractFn(name: string): string {
  const asyncStart = HOLLOW_JS.indexOf(`async function ${name}(`);
  const start = asyncStart !== -1 ? asyncStart : HOLLOW_JS.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`Function ${name} not found in hollow-shell.js`);
  const braceStart = HOLLOW_JS.indexOf("{", start);
  let depth = 0;
  for (let i = braceStart; i < HOLLOW_JS.length; i++) {
    const ch = HOLLOW_JS[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return HOLLOW_JS.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function ${name}`);
}

describe("Cycle 1 Hollow Shell P1 fixes (#155, #156, #157, #158, #159, #150)", () => {
  test("#156: stale sessionsPanelEl/renderSessionsPanel removed and C4/GOBP hydration succeed cleanly", async () => {
    expect(HOLLOW_JS).not.toContain("sessionsPanelEl");
    expect(HOLLOW_JS).not.toContain("renderSessionsPanel");

    let tabsRendered = 0;
    let ownerUpdated = 0;
    const state: any = { threads: [], activeThreadId: "", replyTarget: "stale" };
    const hydrateThreadsFromC4Tree = new Function(
      "state", "harnessFamilyFromId", "harnessLabel", "subagentFromC4Node", "renderThreadsTabs", "updateC4OwnerFrameOnCanvas",
      `${extractFn("hydrateThreadsFromC4Tree")}\nreturn hydrateThreadsFromC4Tree;`,
    )(
      state,
      () => "moore",
      (h: string) => h,
      (n: any) => n,
      () => { tabsRendered++; },
      () => { ownerUpdated++; },
    );

    hydrateThreadsFromC4Tree({
      id: "c4:root",
      level: "context",
      children: [{
        id: "c4:thread:repro1",
        level: "thread",
        name: "thread-repro1",
        metadata: { threadId: "thread-repro1", linkedProjects: ["proj-a"] },
        children: [{ id: "c4:session:s1", level: "session", name: "orch-1", metadata: { sessionId: "s1" }, children: [] }],
      }],
    });
    expect(state.threads.length).toBe(1);
    expect(state.threads[0].id).toBe("thread-repro1");
    expect(state.activeThreadId).toBe("thread-repro1");
    expect(tabsRendered).toBe(1);
    expect(ownerUpdated).toBe(1);

    const hydrateThreadsFromGobp = new Function(
      "state", "fetch", "mapHarnessKind", "renderThreadsTabs", "updateC4OwnerFrameOnCanvas", "console",
      `${extractFn("hydrateThreadsFromGobp")}\nreturn hydrateThreadsFromGobp;`,
    )(
      state,
      async () => ({
        ok: true,
        json: async () => ({
          structuredContent: {
            threads: [{ id: "gobp-1", title: "GOBP Thread", members: [{ sessionId: "m1", alias: "alpha", liveStatus: "running" }] }],
          },
        }),
      }),
      () => "google",
      () => { tabsRendered++; },
      () => { ownerUpdated++; },
      { warn() {} },
    );
    await hydrateThreadsFromGobp();
    expect(state.threads[0].id).toBe("gobp-1");
    expect(tabsRendered).toBe(2);
    expect(ownerUpdated).toBe(2);
    expect(HOLLOW_JS).toContain('[hollow-shell] C4 hydration failed:');
    expect(HOLLOW_JS).toContain('[hollow-shell] GOBP thread hydration failed:');
  });

  test("#155 + Saved/Live duplicate Active: accordion toggles in place without closing flyout and prevents duplicate Active", () => {
    const { MiniNode, doc, register } = createMiniDom();
    const presetBtn = new MiniNode("button");
    presetBtn.setAttribute("data-testid", "preset-moore-machine-b");
    presetBtn.className = "is-active";
    presetBtn.textContent = "Moore Machine B";

    const nameSel = register("automaton-name", "select") as any;
    nameSel.value = "Saved Alpha";
    nameSel.options = [
      { value: "Saved Alpha", textContent: "Saved Alpha" },
      { value: "Saved Alpha", textContent: "Saved Alpha (dup)" },
      { value: "Saved Beta", textContent: "Saved Beta" },
    ];
    const kindSel = register("struct-machine-kind", "select") as any;
    kindSel.value = "moore";
    kindSel.options = [{ value: "nfa", textContent: "NFA" }, { value: "turing", textContent: "Turing" }];

    doc.querySelectorAll = (sel: string) => sel.includes("#preset-chips") ? [presetBtn] : [];

    const flyout = register("hs-machine-flyout", "div");
    doc.body.appendChild(flyout);
    flyout.hidden = false;

    const state: any = { machineFlyoutOpen: true, machineOpenCategory: "deterministic", selectedSavedName: "" };
    const elFn = new Function("document", "Node", `${extractFn("el")}\nreturn el;`)(doc, MiniNode);
    const fns = new Function(
      "state", "document", "el", "machineFlyoutEl", "machinePickerLabelEl", "classifyPresetCategory", "setMachineFlyoutOpen", "showToast",
      `${extractFn("collectMachineCategories")}\n${extractFn("updateMachinePickerLabel")}\n${extractFn("syncMachineFlyoutExpansion")}\n${extractFn("renderMachineFlyout")}\nreturn { collectMachineCategories, renderMachineFlyout };`,
    )(
      state, doc, elFn, flyout, null,
      () => "deterministic",
      (open: boolean) => { state.machineFlyoutOpen = open; flyout.hidden = !open; },
      () => {},
    );

    const presetCats = fns.collectMachineCategories();
    expect(presetCats.saved.filter((i: any) => i.tag === "Active").length).toBe(0);

    state.selectedSavedName = "Saved Alpha";
    const savedCats = fns.collectMachineCategories();
    expect(savedCats.saved.filter((i: any) => i.tag === "Active").length).toBe(1);

    let docClickClosed = false;
    doc.body.addEventListener("click", () => {
      docClickClosed = true;
    });

    fns.renderMachineFlyout(true);
    const savedCatBtn = flyout.querySelector('[data-testid="hs-machine-cat-saved"]');
    expect(savedCatBtn).not.toBeNull();
    const ev = savedCatBtn!.dispatch("click");
    expect(state.machineOpenCategory).toBe("saved");
    expect(flyout.hidden).toBe(false);
    expect(docClickClosed).toBe(false);
    expect(flyout.querySelector('[data-testid="hs-machine-cat-saved"]')).toBe(savedCatBtn);
    expect(savedCatBtn!.getAttribute("aria-expanded")).toBe("true");
    expect(ev.type).toBe("click");
  });

  test("#157: normalizeDebugPanel aligns hook path, isolates DEBUGGER_BASE_URL, and catches 403 inline", async () => {
    const { MiniNode, doc, register } = createMiniDom();
    const panel = register("panel-debug", "div");
    const card = new MiniNode("div");
    card.className = "subcard";
    const cmdSel = new MiniNode("select") as any;
    cmdSel.setAttribute("aria-label", "Hook command");
    const opt1 = new MiniNode("option") as any;
    opt1.value = "bun packages/debugger/debugger-service/hooks/claude-reverse-hook.mjs";
    opt1.textContent = opt1.value;
    cmdSel.options = [opt1];
    cmdSel.selectedIndex = 0;
    Object.defineProperty(cmdSel, "value", {
      get: () => cmdSel.options[cmdSel.selectedIndex]?.value ?? "",
      set: (v: string) => { cmdSel.options[0].value = v; },
    });
    const evSel = new MiniNode("select"); evSel.setAttribute("aria-label", "Hook event"); evSel.value = "Stop";
    const paySel = new MiniNode("select"); paySel.setAttribute("aria-label", "Hook payload JSON"); paySel.value = '{"hook_event_name":"Stop"}';
    const runBtn = new MiniNode("button"); runBtn.textContent = "Run Hook Dry-Run";
    card.appendChild(cmdSel); card.appendChild(evSel); card.appendChild(paySel); card.appendChild(runBtn);
    panel.appendChild(card);

    let lastBody: any = null;
    const toasts: Array<{ msg: string; isErr?: boolean }> = [];
    const elFn = new Function("document", "Node", `${extractFn("el")}\nreturn el;`)(doc, MiniNode);
    const normalizeDebugPanel = new Function(
      "document", "window", "el", "showToast", "fetch",
      `${extractFn("normalizeDebugPanel")}\nreturn normalizeDebugPanel;`,
    )(
      doc,
      { location: { origin: "http://127.0.0.1:59999" } },
      elFn,
      (msg: string, isErr?: boolean) => toasts.push({ msg, isErr }),
      async (_url: string, init: any) => {
        lastBody = JSON.parse(init.body);
        return {
          ok: false,
          status: 403,
          text: async () => JSON.stringify({ ok: false, error: "Hook command is not allowlisted" }),
        };
      },
    );

    normalizeDebugPanel();
    expect(opt1.value).toBe("bun debugger-service/hooks/claude-reverse-hook.mjs");
    (runBtn as any).closest = (s: string) => s === ".subcard" ? card : null;
    runBtn.dispatch("click");
    await new Promise((r) => setTimeout(r, 15));

    expect(lastBody.command).toBe("bun debugger-service/hooks/claude-reverse-hook.mjs");
    expect(lastBody.env.DEBUGGER_BASE_URL).toBe("http://127.0.0.1:59999");
    const errBox = card.querySelector('[data-testid="hs-hook-dry-run-error"]');
    expect(errBox).not.toBeNull();
    expect(errBox!.getAttribute("role")).toBe("alert");
    expect(errBox!.textContent).toContain("HTTP 403");
    expect(toasts.some((t) => t.isErr)).toBe(true);
  });

  test("#158: Command Palette switches input to text, closes on Escape with non-empty text, and shows empty state", async () => {
    const { MiniNode, doc, register } = createMiniDom();
    const dlg = register("cmdk-dialog", "dialog") as any;
    dlg.open = true;
    dlg.close = () => { dlg.open = false; dlg.dispatch("close"); };
    const search = register("cmdk-search", "input") as any;
    search.setAttribute("type", "search");
    search.value = "zzznomatch99999";
    const list = register("cmdk-list", "div");
    dlg.appendChild(search);
    dlg.appendChild(list);

    let obsCb: (() => void) | null = null;
    const MockMO = class { constructor(cb: () => void) { obsCb = cb; } observe() {} };
    const elFn = new Function("document", "Node", `${extractFn("el")}\nreturn el;`)(doc, MiniNode);
    const mountCmdk = new Function(
      "document", "Element", "HTMLElement", "MutationObserver", "el", "setTimeout",
      `${extractFn("mountCmdkEnhancements")}\nreturn mountCmdkEnhancements;`,
    )(doc, MiniNode, MiniNode, MockMO, elFn, (fn: Function) => { fn(); return 0; });

    mountCmdk();
    expect(search.getAttribute("type")).toBe("text");
    const empty = list.querySelector('[data-testid="hs-cmdk-empty"]');
    expect(empty).not.toBeNull();
    expect(empty!.textContent).toBe("No matching states, commands, or machines");

    const item = new MiniNode("button");
    item.className = "cmdk-item";
    list.appendChild(item);
    obsCb?.();
    expect(list.querySelector('[data-testid="hs-cmdk-empty"]')).toBeNull();

    const esc = search.dispatch("keydown", { key: "Escape" });
    expect(esc.defaultPrevented).toBe(true);
    expect(dlg.open).toBe(false);

    // Focus restoration: preserve #hs-nav-search over synthetic #btn-cmdk click & clear on .cmdk-item click
    const docListeners = new Map<string, Array<{ fn: Function; capture: boolean }>>();
    const focusLog: string[] = [];
    const navSearch = register("hs-nav-search", "button") as any;
    const btnCmdk = register("btn-cmdk", "button") as any;
    navSearch.isConnected = true; navSearch.focus = () => { focusLog.push("hs-nav-search"); doc.activeElement = navSearch; };
    btnCmdk.isConnected = true; btnCmdk.focus = () => { focusLog.push("btn-cmdk"); doc.activeElement = btnCmdk; };
    navSearch.closest = (s: string) => s.includes("#hs-nav-search") ? navSearch : null;
    btnCmdk.closest = (s: string) => s.includes("#btn-cmdk") ? btnCmdk : null;
    const cmdItem = new MiniNode("button") as any;
    cmdItem.className = "cmdk-item";
    cmdItem.closest = (s: string) => s.includes("cmdk-item") ? cmdItem : null;
    const docWithEvents = {
      ...doc,
      addEventListener: (t: string, fn: Function, c?: boolean) => {
        const arr = docListeners.get(t) ?? [];
        arr.push({ fn, capture: Boolean(c) });
        docListeners.set(t, arr);
      },
    };
    const dlg2 = register("cmdk-dialog", "dialog") as any;
    dlg2.open = false;
    dlg2.close = () => { dlg2.open = false; dlg2.dispatch("close"); };
    const search2 = register("cmdk-search", "input") as any;
    const list2 = register("cmdk-list", "div");
    dlg2.appendChild(search2); dlg2.appendChild(list2);
    const doc2 = {
      ...docWithEvents,
      getElementById: (id: string) => id === "cmdk-dialog" ? dlg2 : id === "cmdk-search" ? search2 : id === "cmdk-list" ? list2 : null,
    };
    const mountCmdk2 = new Function(
      "document", "Element", "HTMLElement", "MutationObserver", "el", "setTimeout",
      `${extractFn("mountCmdkEnhancements")}\nreturn mountCmdkEnhancements;`,
    )(doc2, MiniNode, MiniNode, MockMO, elFn, (fn: Function) => { fn(); return 0; });
    mountCmdk2();
    const fireDocClick = (target: any, isTrusted: boolean) => {
      for (const l of docListeners.get("click") ?? []) l.fn({ target, isTrusted });
    };
    fireDocClick(navSearch, true);
    fireDocClick(btnCmdk, false);
    dlg2.open = true;
    search2.dispatch("keydown", { key: "Escape" });
    expect(focusLog).toEqual(["hs-nav-search"]);
    focusLog.length = 0;
    fireDocClick(btnCmdk, true);
    dlg2.open = true;
    fireDocClick(cmdItem, true);
    dlg2.close();
    expect(focusLog).toEqual([]);
  });

  test("#159: responsive #hs-c4-bar wrapping and non-clipping active breadcrumb", () => {
    expect(HOLLOW_CSS).not.toContain("max-width: 245px;");
    expect(HOLLOW_CSS).toContain("@media (max-width: 1360px)");
    expect(HOLLOW_CSS).toContain("text-overflow: ellipsis;");
    expect(HOLLOW_CSS).toContain("clamp(180px, 32vw, 440px)");
    expect(HOLLOW_CSS).toContain('html[data-shell="hollow"] .hs-c4-crumb.is-current');
    expect(HOLLOW_CSS).toContain("flex: 0 0 auto;");
    expect(HOLLOW_JS).toContain('"aria-current": isCurrent ? "location" : undefined');
    expect(HOLLOW_JS).toContain("c4BreadcrumbsEl.scrollLeft = c4BreadcrumbsEl.scrollWidth;");
  });

  test("#150: collectDomStateOutputs maps classic q₁..q₄ rows via SVG data-state-id and mermaidToColang emits valid Colang v0 (.co)", () => {
    const svgNodes = [
      { getAttribute: (k: string) => k === "data-state-id" ? "Q1" : k === "aria-label" ? "State q₁ (Q1), output 0" : null },
      { getAttribute: (k: string) => k === "data-state-id" ? "Q2" : k === "aria-label" ? "State q₂ (Q2), output 1, active" : null },
      { getAttribute: (k: string) => k === "data-state-id" ? "Q3" : k === "aria-label" ? "State q₃ (Q3), output 0" : null },
      { getAttribute: (k: string) => k === "data-state-id" ? "Q4" : k === "aria-label" ? "State q₄ (Q4), output 0" : null },
    ];
    const tableRows = [
      { querySelectorAll: () => [{ textContent: "q₁" }, { textContent: "0" }] },
      { querySelectorAll: () => [{ textContent: "q₂" }, { textContent: "1" }] },
      { querySelectorAll: () => [{ textContent: "q₃" }, { textContent: "0" }] },
      { querySelectorAll: () => [{ textContent: "q₄" }, { textContent: "0" }] },
    ];
    const mockDoc = {
      querySelectorAll: (sel: string) => {
        if (sel.includes(".svg-node[data-state-id]")) return svgNodes;
        if (sel.includes("#output-table-wrap tbody tr")) return tableRows;
        return [];
      },
    };
    const helpers = new Function(
      "document",
      `${extractFn("sanitizeColangIdent")}\n${extractFn("sanitizeColangEvent")}\n${extractFn("formatColangOutput")}\n${extractFn("collectDomStateOutputs")}\n${extractFn("mermaidToColang")}\nreturn { collectDomStateOutputs, mermaidToColang };`,
    )(mockDoc);

    const domOutputs = helpers.collectDomStateOutputs();
    expect(domOutputs.get("Q1")).toBe("0");
    expect(domOutputs.get("Q2")).toBe("1");
    expect(domOutputs.get("Q3")).toBe("0");
    expect(domOutputs.get("Q4")).toBe("0");

    const mooreBMermaid = [
      "stateDiagram-v2",
      "  [*] --> Q4",
      "  Q4 --> Q2: 0",
      "  Q4 --> Q2: 1",
      "  Q1 --> Q2: 0",
      "  Q1 --> Q3: 1",
      "  Q2 --> Q1: 0",
      "  Q2 --> Q3: 1",
      "  Q3 --> Q1: 0",
      "  Q3 --> Q2: 1",
      "  Q2 --> [*]",
    ].join("\n");
    const coB = helpers.mermaidToColang(mooreBMermaid, {
      machineName: "Moore Machine B",
      outputs: domOutputs,
    });
    expect(coB).not.toContain("stateDiagram-v2");
    expect(coB).toContain("machine moore_machine_b kind moore:");
    expect(coB).toContain("outputs [0, 1]");
    expect(coB).not.toContain("idle");
    expect(coB).not.toContain("done");
    expect(coB).toContain("kind initial");
    expect(coB).toContain("kind accept");
    const resB = compileColangToSm(coB);
    expect(resB.ok).toBe(true);

    const gatedMermaid = [
      "stateDiagram-v2",
      "  [*] --> INIT",
      "  INIT --> GATE: run",
      "  GATE --> DONE: approve [qa_ok] (BP)",
      "  GATE --> DONE: approve [qa_ok]",
      "  GATE --> INIT: approve [qa_ok]",
      "  DONE --> [*]",
    ].join("\n");
    const coGated = helpers.mermaidToColang(gatedMermaid, {
      machineName: "Gated Flow",
      outputs: new Map([["INIT", "idle"], ["GATE", "pause:Bash"], ["DONE", "done"]]),
    });
    expect(coGated).not.toContain("stateDiagram-v2");
    expect(coGated).toContain('output "pause:Bash"');
    expect(coGated).toContain("kind gate");
    const resGated = compileColangToSm(coGated);
    expect(resGated.ok).toBe(true);
  });
});
