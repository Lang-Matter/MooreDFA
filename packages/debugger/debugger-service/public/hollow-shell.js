(function () {
  "use strict";

  const rootEl = document.documentElement;
  if (rootEl.getAttribute("data-shell") !== "hollow") return;

  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "className") node.className = String(v);
        else if (k === "text") node.textContent = String(v);
        else if (k === "value") node.value = String(v);
        else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v === true) node.setAttribute(k, "");
        else node.setAttribute(k, String(v));
      }
    }
    if (Array.isArray(children)) {
      for (const ch of children) {
        if (ch !== null && ch !== undefined && ch !== false) {
          node.appendChild(typeof ch === "string" ? document.createTextNode(ch) : ch);
        }
      }
    } else if (typeof children === "string") {
      node.appendChild(document.createTextNode(children));
    } else if (children instanceof Node) {
      node.appendChild(children);
    }
    return node;
  }

  function svgIcon(shapes, size) {
    const s = size || 14;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", String(s));
    svg.setAttribute("height", String(s));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.35");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    for (const [tag, attrs] of shapes) {
      const n = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
      svg.appendChild(n);
    }
    return svg;
  }

  // Authentic outline SVG icons (1.35px stroke, zero raw Unicode glyphs, zero letter badges)
  const ICONS = {
    home: () => svgIcon([
      ["path", { d: "M2.4 7.3 8 2.6l5.6 4.7" }],
      ["path", { d: "M4 6.6v6.2a.8.8 0 0 0 .8.8h6.4a.8.8 0 0 0 .8-.8V6.6" }],
      ["path", { d: "M6.6 13.6v-3.7h2.8v3.7" }],
    ]),
    search: () => svgIcon([
      ["circle", { cx: 7, cy: 7, r: 4.2 }],
      ["line", { x1: 10.2, y1: 10.2, x2: 13.5, y2: 13.5 }],
    ]),
    plus: () => svgIcon([
      ["line", { x1: 8, y1: 3.1, x2: 8, y2: 12.9 }],
      ["line", { x1: 3.1, y1: 8, x2: 12.9, y2: 8 }],
    ]),
    panelOne: () => svgIcon([
      ["rect", { x: 2.3, y: 2.8, width: 11.4, height: 10.4, rx: 1.6 }],
    ]),
    panelTwo: () => svgIcon([
      ["rect", { x: 2.3, y: 2.8, width: 11.4, height: 10.4, rx: 1.6 }],
      ["line", { x1: 8.6, y1: 2.8, x2: 8.6, y2: 13.2 }],
    ]),
    // Classic Autism puzzle piece icon (16x16 grid, 1.35px stroke)
    plugins: () => svgIcon([
      ["path", { d: "M3 5.2h3.1a1.55 1.55 0 1 1 3.1 0H12.3v3a1.55 1.55 0 1 0 0 3.1v2.2H9.1a1.55 1.55 0 1 1-3.1 0H3v-2.7a1.55 1.55 0 1 0 0-3.1Z" }],
    ]),
    layerUp: () => svgIcon([
      ["line", { x1: 8, y1: 12.8, x2: 8, y2: 3.4 }],
      ["polyline", { points: "4.4 7 8 3.4 11.6 7" }],
    ]),
    layerDown: () => svgIcon([
      ["line", { x1: 8, y1: 3.2, x2: 8, y2: 12.6 }],
      ["polyline", { points: "4.4 9 8 12.6 11.6 9" }],
    ]),
    chevronRight: () => svgIcon([["polyline", { points: "6 3.5 10.5 8 6 12.5" }]], 12),
    chevronDown: () => svgIcon([["polyline", { points: "3.5 6 8 10.5 12.5 6" }]], 12),
    close: () => svgIcon([
      ["line", { x1: 4, y1: 4, x2: 12, y2: 12 }],
      ["line", { x1: 12, y1: 4, x2: 4, y2: 12 }],
    ], 12),
    sliders: () => svgIcon([
      ["line", { x1: 2.5, y1: 4.5, x2: 13.5, y2: 4.5 }],
      ["line", { x1: 2.5, y1: 8, x2: 13.5, y2: 8 }],
      ["line", { x1: 2.5, y1: 11.5, x2: 13.5, y2: 11.5 }],
      ["circle", { cx: 6, cy: 4.5, r: 1.4, fill: "var(--bg-surface)" }],
      ["circle", { cx: 10.5, cy: 8, r: 1.4, fill: "var(--bg-surface)" }],
      ["circle", { cx: 5.5, cy: 11.5, r: 1.4, fill: "var(--bg-surface)" }],
    ], 13),
    // Subtle paper-pencil harness-native icons (NO letter badges)
    harnessGoogle: () => svgIcon([
      ["path", { d: "M8 2.2c.4 3.1 2.7 5.4 5.8 5.8-3.1.4-5.4 2.7-5.8 5.8-.4-3.1-2.7-5.4-5.8-5.8 3.1-.4 5.4-2.7 5.8-5.8Z" }],
    ]),
    harnessAnthropic: () => svgIcon([
      ["line", { x1: 8, y1: 2.4, x2: 8, y2: 13.6 }],
      ["line", { x1: 2.4, y1: 8, x2: 13.6, y2: 8 }],
      ["line", { x1: 4.1, y1: 4.1, x2: 11.9, y2: 11.9 }],
      ["line", { x1: 11.9, y1: 4.1, x2: 4.1, y2: 11.9 }],
    ]),
    harnessCodex: () => svgIcon([
      ["rect", { x: 2.6, y: 3.1, width: 10.8, height: 9.8, rx: 1.8 }],
      ["polyline", { points: "5.2 6.4 7.1 8 5.2 9.6" }],
      ["line", { x1: 8.6, y1: 9.6, x2: 10.8, y2: 9.6 }],
    ]),
    harnessOpenCode: () => svgIcon([
      ["circle", { cx: 8, cy: 8, r: 5.2 }],
      ["rect", { x: 5.8, y: 5.8, width: 4.4, height: 4.4, rx: 0.7 }],
    ]),
    harnessMoore: () => svgIcon([
      ["circle", { cx: 8, cy: 8, r: 5.6 }],
      ["circle", { cx: 8, cy: 8, r: 3 }],
      ["circle", { cx: 8, cy: 8, r: 1, fill: "currentColor", stroke: "none" }],
    ]),
  };

  function harnessIcon(harness) {
    switch (harness) {
      case "google": return ICONS.harnessGoogle();
      case "anthropic": return ICONS.harnessAnthropic();
      case "codex": return ICONS.harnessCodex();
      case "opencode": return ICONS.harnessOpenCode();
      default: return ICONS.harnessMoore();
    }
  }

  function harnessLabel(harness) {
    switch (harness) {
      case "google": return "Google · Antigravity";
      case "anthropic": return "Anthropic · Claude";
      case "codex": return "Codex CLI";
      case "opencode": return "OpenCode";
      default: return "Moore Kernel";
    }
  }

  // ---- Workspace State: Threads (linked_projects) & C4 Stack (Zero chat / no composer) ----
  const state = {
    activePanel: "canvas", // used in 1-panel / narrow viewport mode ("canvas" | "sidepanel")
    buildTabActive: false,
    machineFlyoutOpen: false,
    machineOpenCategory: "deterministic",
    selectedSavedName: "",
    simpleMode: false,
    qualsCount: 0,
    activeThreadId: "thread-moore-core",
    threads: [
      {
        id: "thread-moore-core",
        name: "moore-core",
        linkedProjects: ["packages/core-model", "packages/debugger", "packages/desktop-panel"],
        sessions: [
          {
            id: "ses-paper-shell",
            title: "Parchment Shell & Edge-Pill Solver",
            harness: "google",
            depth: 0,
            status: "running",
            subagents: [
              { id: "sub-canvas-eng", role: "frontend-engineer", harness: "google", depth: 1, status: "running" },
              { id: "sub-shell-ui", role: "design-reviewer", harness: "opencode", depth: 1, status: "idle" },
              { id: "sub-c4-wire", role: "backend-engineer", harness: "moore", depth: 1, status: "idle" },
            ],
          },
          {
            id: "ses-automaton-verify",
            title: "Moore Machine B Regression Gate",
            harness: "codex",
            depth: 0,
            status: "idle",
            subagents: [
              { id: "sub-scxml", role: "debug-investigator", harness: "codex", depth: 1, status: "idle" },
            ],
          },
        ],
      },
      {
        id: "thread-harness-adapters",
        name: "harness-adapters",
        linkedProjects: ["packages/plugin", "packages/debugger/hooks"],
        sessions: [
          {
            id: "ses-bridge-sync",
            title: "Cross-Harness Hook Bridge",
            harness: "anthropic",
            depth: 0,
            status: "running",
            subagents: [
              { id: "sub-stealth-proof", role: "architecture-reviewer", harness: "moore", depth: 1, status: "idle" },
            ],
          },
        ],
      },
      {
        id: "thread-evals-ci",
        name: "evals-ci",
        linkedProjects: ["packages/orchestrators-backlog", "tests/"],
        sessions: [
          {
            id: "ses-combinatorial",
            title: "Combinatorial UI & A11y Matrix",
            harness: "opencode",
            depth: 0,
            status: "idle",
            subagents: [],
          },
        ],
      },
    ],
    // C4 Zoom State (synced live with /api/c4/levels, /api/c4/tree, /api/c4/navigate)
    c4Levels: [],
    c4Root: null,
    c4Path: [{ id: "c4:root", level: "root", label: "Context" }],
    c4CurrentNode: null,
    c4SelectedChildId: null,
    c4ZoomedIntoAutomaton: true, // start on live Automaton canvas with subtle dashed owner frame
  };

  function activeThread() {
    return state.threads.find((t) => t.id === state.activeThreadId) || state.threads[0];
  }

  function showToast(msg, isErr) {
    const region = document.getElementById("toast-region");
    if (!region) return;
    const node = el("div", { className: "toast" + (isErr ? " is-err" : ""), text: msg });
    region.appendChild(node);
    setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, 2800);
  }

  // ---- Layout Mode Helpers ----
  function setPanels(count) {
    const next = count === 1 ? "1" : "2";
    rootEl.setAttribute("data-panels", next);
    if (next === "1" && !rootEl.getAttribute("data-active-panel")) {
      rootEl.setAttribute("data-active-panel", state.activePanel);
    }
    const b1 = document.getElementById("hs-btn-1panel");
    const b2 = document.getElementById("hs-btn-2panel");
    if (b1) b1.setAttribute("aria-pressed", next === "1" ? "true" : "false");
    if (b2) b2.setAttribute("aria-pressed", next === "2" ? "true" : "false");
    syncAuthorToggleAria();
  }

  function setSinglePanel(panel) {
    state.activePanel = panel === "sidepanel" ? "sidepanel" : "canvas";
    rootEl.setAttribute("data-active-panel", state.activePanel);
    const bc = document.getElementById("hs-single-canvas");
    const bs = document.getElementById("hs-single-sidepanel");
    if (bc) bc.setAttribute("aria-pressed", state.activePanel === "canvas" ? "true" : "false");
    if (bs) bs.setAttribute("aria-pressed", state.activePanel === "sidepanel" ? "true" : "false");
  }

  // ---- Band 1 (Hollow OpenCode: Home / Search / New | Threads | 1|2 · Plugins · Theme · ⌘K · Overflow) ----
  let threadsStripEl = null;
  let simplePillEl = null;
  let qualsChipEl = null;
  let overflowWrapEl = null;
  let overflowBtnEl = null;
  let overflowMenuEl = null;

  function renderThreadsTabs() {
    if (!threadsStripEl) return;
    while (threadsStripEl.firstChild) threadsStripEl.removeChild(threadsStripEl.firstChild);
    for (const thread of state.threads) {
      const selected = thread.id === state.activeThreadId;
      const countText = `${thread.linkedProjects.length} proj`;
      const tab = el("button", {
        type: "button",
        role: "tab",
        className: "hs-thread-tab",
        "data-testid": "hs-thread-" + thread.id,
        "aria-selected": selected ? "true" : "false",
        title: `Thread (Channel) ${thread.name} — projects: ${thread.linkedProjects.join(", ")}`,
        onClick: () => {
          state.activeThreadId = thread.id;
          renderThreadsTabs();
          updateC4OwnerFrameOnCanvas();
        },
      }, [
        el("span", { text: thread.name }),
        el("span", { className: "hs-thread-proj-count", text: countText }),
      ]);
      threadsStripEl.appendChild(tab);
    }
  }

  function addStateFromHeader() {
    if (!state.c4ZoomedIntoAutomaton) {
      state.c4ZoomedIntoAutomaton = true;
      renderC4Stage();
    }
    openBuildTab();
    const addBtn = document.getElementById("btn-add-state");
    if (addBtn) addBtn.click();
  }

  function openPluginsDialog() {
    let dlg = document.getElementById("hs-plugins-dialog");
    if (!dlg) {
      dlg = el("dialog", { id: "hs-plugins-dialog", className: "modal-dialog", "data-testid": "hs-plugins-dialog", "aria-label": "Plugins" }, [
        el("div", { className: "modal-head" }, [
          el("h2", { className: "subcard-title", text: "Plugins & Bridges" }),
          el("button", { type: "button", className: "btn btn-sm", text: "Close", onClick: () => dlg.close() }),
        ]),
        el("div", { className: "hs-plugins-list" }, [
          el("div", { className: "hs-plugin-row" }, [
            el("div", null, [
              el("strong", { text: "orchestrators-backlog" }),
              el("div", { className: "muted-text", text: "Side Panel host for Threads, orchestrator lineage, and review queues" }),
            ]),
            el("span", { className: "hs-status-badge is-running", text: "Active" }),
          ]),
          el("div", { className: "hs-plugin-row" }, [
            el("div", null, [
              el("strong", { text: "moore-c4-mcp" }),
              el("div", { className: "muted-text", text: "Minimal stdio MCP server for C4 navigation & reverse-drive" }),
            ]),
            el("span", { className: "hs-status-badge is-running", text: "Connected" }),
          ]),
          el("div", { className: "hs-plugin-row" }, [
            el("div", null, [
              el("strong", { text: "harness-debug-bridge" }),
              el("div", { className: "muted-text", text: "Google, Anthropic, Codex, OpenCode hook adapter" }),
            ]),
            el("span", { className: "hs-status-badge", text: "Ready" }),
          ]),
        ]),
      ]);
      document.body.appendChild(dlg);
    }
    if (typeof dlg.showModal === "function") dlg.showModal();
  }

  async function syncSimpleMode(toggle) {
    try {
      const res = toggle
        ? await fetch("/api/simple-mode", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled: !state.simpleMode }),
          })
        : await fetch("/api/simple-mode");
      if (!res.ok) return;
      const data = await res.json();
      state.simpleMode = Boolean(data && (data.enabled ?? (data.simpleMode && data.simpleMode.enabled)));
      if (simplePillEl) {
        simplePillEl.textContent = state.simpleMode ? "Simple Mode: On" : "Simple Mode: Off";
        simplePillEl.className = "hs-mode-pill" + (state.simpleMode ? " is-on" : "");
        simplePillEl.setAttribute("aria-pressed", state.simpleMode ? "true" : "false");
      }
      if (toggle) showToast(`Simple Mode ${state.simpleMode ? "enabled (stealth default)" : "disabled"}`);
    } catch {}
  }

  async function syncQuals() {
    try {
      const res = await fetch("/api/quals");
      if (!res.ok) return;
      const data = await res.json();
      const quals = Array.isArray(data && data.quals) ? data.quals : [];
      state.qualsCount = quals.length;
      if (qualsChipEl) qualsChipEl.textContent = `Quals: ${state.qualsCount}`;
    } catch {}
  }

  function positionOverflowMenu() {
    if (!overflowMenuEl || !overflowBtnEl || overflowMenuEl.hidden) return;
    const r = overflowBtnEl.getBoundingClientRect();
    const top = Math.min(window.innerHeight - 12, Math.max(8, Math.round(r.bottom + 6)));
    const right = Math.max(8, Math.round(window.innerWidth - r.right));
    overflowMenuEl.style.top = top + "px";
    overflowMenuEl.style.right = right + "px";
    overflowMenuEl.style.left = "auto";
  }

  function setOverflowOpen(open) {
    if (!overflowMenuEl || !overflowBtnEl) return;
    overflowMenuEl.hidden = !open;
    overflowBtnEl.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) positionOverflowMenu();
  }

  function mountTopStrip() {
    const topbar = document.querySelector(".topbar");
    if (!topbar || document.getElementById("hs-topstrip")) return;

    threadsStripEl = el("div", {
      className: "hs-threads-strip",
      role: "tablist",
      "aria-label": "Threads (Slack channels)",
      "data-testid": "hs-threads-strip",
    });

    simplePillEl = el("button", {
      type: "button",
      id: "hs-btn-simple-mode",
      className: "hs-mode-pill",
      "data-testid": "hs-btn-simple-mode",
      "aria-pressed": "false",
      text: "Simple Mode: Off",
      onClick: () => syncSimpleMode(true),
    });

    qualsChipEl = el("span", {
      id: "hs-quals-chip",
      className: "hs-quals-chip",
      "data-testid": "hs-quals-chip",
      text: "Quals: —",
    });

    overflowBtnEl = el("button", {
      type: "button",
      id: "hs-btn-more",
      className: "hs-nav-btn",
      "data-testid": "hs-btn-more",
      "aria-label": "More workspace controls",
      "aria-expanded": "false",
      title: "More (Simple Mode / Quals)",
      onClick: (ev) => {
        ev.stopPropagation();
        setOverflowOpen(Boolean(overflowMenuEl && overflowMenuEl.hidden));
      },
    }, [el("span", { text: "More" })]);

    overflowMenuEl = el("div", {
      id: "hs-overflow-menu",
      className: "hs-overflow-menu",
      "data-testid": "hs-overflow-menu",
      role: "menu",
      hidden: true,
    }, [simplePillEl, qualsChipEl]);
    document.body.appendChild(overflowMenuEl);
    overflowWrapEl = el("div", { className: "hs-overflow-wrap" }, [overflowBtnEl]);

    const curPanels = rootEl.getAttribute("data-panels") === "1" ? "1" : "2";
    const rightControls = el("div", { className: "hs-right-controls" }, [
      el("div", { className: "hs-segmented", role: "group", "aria-label": "Panel layout" }, [
        el("button", {
          type: "button",
          id: "hs-btn-1panel",
          className: "hs-seg-btn",
          "data-testid": "hs-btn-1panel",
          "aria-pressed": curPanels === "1" ? "true" : "false",
          title: "1-Panel Focus — Moore Graph fills full workspace",
          onClick: () => setPanels(1),
        }, [ICONS.panelOne(), el("span", { text: "1-Panel" })]),
        el("button", {
          type: "button",
          id: "hs-btn-2panel",
          className: "hs-seg-btn",
          "data-testid": "hs-btn-2panel",
          "aria-pressed": curPanels === "2" ? "true" : "false",
          title: "2-Panel Split — Moore Graph + Right Side Panel",
          onClick: () => setPanels(2),
        }, [ICONS.panelTwo(), el("span", { text: "2-Panel" })]),
      ]),
      el("button", {
        type: "button",
        id: "btn-plugins",
        className: "hs-plugin-btn",
        "data-testid": "btn-plugins",
        title: "Plugins & Bridges",
        "aria-label": "Plugins",
        onClick: openPluginsDialog,
      }, [ICONS.plugins(), el("span", { text: "Plugins" })]),
    ]);

    // Relocate global Theme + ⌘K controls from legacy topbar into Band 1
    const themeBtn = document.getElementById("btn-theme");
    if (themeBtn) rightControls.appendChild(themeBtn);
    const cmdkBtn = document.getElementById("btn-cmdk");
    if (cmdkBtn) rightControls.appendChild(cmdkBtn);
    rightControls.appendChild(overflowWrapEl);

    const strip = el("div", { id: "hs-topstrip", className: "hs-topstrip", "data-testid": "hs-topstrip" }, [
      el("div", { className: "hs-nav-group", role: "navigation", "aria-label": "Workspace navigation" }, [
        el("button", {
          type: "button",
          className: "hs-nav-btn",
          id: "hs-nav-home",
          "data-testid": "hs-nav-home",
          "aria-label": "Home",
          title: "Home — Zoom C4 to top Context level",
          onClick: () => jumpC4ToIndex(0),
        }, [ICONS.home(), el("span", { text: "Home" })]),
        el("button", {
          type: "button",
          className: "hs-nav-btn",
          id: "hs-nav-search",
          "data-testid": "hs-nav-search",
          "aria-label": "Search",
          title: "Search commands & presets (Ctrl+K)",
          onClick: () => {
            const btn = document.getElementById("btn-cmdk");
            if (btn) btn.click();
          },
        }, [ICONS.search(), el("span", { text: "Search" })]),
        el("button", {
          type: "button",
          className: "hs-nav-btn",
          id: "hs-nav-new",
          "data-testid": "hs-nav-new",
          "aria-label": "New State",
          title: "Add a new state to the active Moore Graph",
          onClick: addStateFromHeader,
        }, [ICONS.plus(), el("span", { text: "New State" })]),
      ]),
      el("div", { className: "hs-threads-wrap" }, [
        el("span", { className: "hs-threads-label", text: "Threads" }),
        threadsStripEl,
      ]),
      rightControls,
    ]);

    topbar.appendChild(strip);

    document.addEventListener("click", (ev) => {
      if (!overflowWrapEl || !overflowMenuEl || overflowMenuEl.hidden) return;
      if (ev.target instanceof Node && (overflowWrapEl.contains(ev.target) || overflowMenuEl.contains(ev.target))) return;
      setOverflowOpen(false);
    });
    window.addEventListener("resize", positionOverflowMenu);
    window.addEventListener("scroll", positionOverflowMenu, true);
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && overflowMenuEl && !overflowMenuEl.hidden) setOverflowOpen(false);
    });

    renderThreadsTabs();
  }

  // ---- Author & Build Tab inside #inspector-panel (replaces drawer inside #canvas-panel) ----
  const LEGACY_TABS = ["spec", "omc", "debug", "xray"];
  let buildTabBtnEl = null;
  let buildPanelEl = null;
  let inboxTabBtnEl = null;
  let inboxPanelEl = null;
  let inboxBadgeEl = null;
  let inboxTabActive = false;
  let mailboxView = "inbox";
  let mailboxMessages = [];
  let mailboxInboxBtn = null;
  let mailboxOutboxBtn = null;
  let mailboxKindEl = null;
  let mailboxToHarnessEl = null;
  let mailboxToActorEl = null;
  let mailboxChannelEl = null;
  let mailboxTopicEl = null;
  let mailboxBodyEl = null;
  let mailboxFeedbackEl = null;
  let mailboxListEl = null;
  let authorToggleBtnEl = null;
  let machinePickerBtnEl = null;
  let machinePickerLabelEl = null;
  let machineFlyoutEl = null;
  let canvasC4NoteEl = null;

  function syncAuthorToggleAria() {
    if (!authorToggleBtnEl) return;
    const isOpen = rootEl.getAttribute("data-panels") !== "1" && state.buildTabActive;
    authorToggleBtnEl.setAttribute("aria-expanded", isOpen ? "true" : "false");
  }

  function setBuildTabActive(active) {
    state.buildTabActive = Boolean(active);
    if (buildTabBtnEl) {
      buildTabBtnEl.setAttribute("aria-selected", state.buildTabActive ? "true" : "false");
      buildTabBtnEl.tabIndex = state.buildTabActive ? 0 : -1;
    }
    if (buildPanelEl) buildPanelEl.hidden = !state.buildTabActive;
    if (state.buildTabActive) {
      for (const tid of LEGACY_TABS) {
        const tb = document.getElementById("tab-" + tid);
        const tp = document.getElementById("panel-" + tid);
        if (tb) {
          tb.setAttribute("aria-selected", "false");
          tb.tabIndex = -1;
        }
        if (tp) tp.hidden = true;
      }
      if (inboxTabActive) setInboxTabActive(false);
      renderMachineFlyout();
    }
    syncAuthorToggleAria();
  }

  function openBuildTab() {
    setPanels(2);
    if (window.innerWidth <= 900) setSinglePanel("sidepanel");
    setBuildTabActive(true);
  }

  function classifyPresetCategory(presetBtn) {
    const tid = (presetBtn.getAttribute("data-testid") || "").toLowerCase();
    const label = (presetBtn.textContent || "").toLowerCase();
    if (tid.includes("turing") || label.includes("turing")) return "turing";
    if (tid.includes("nfa") || tid.includes("non-det") || label.includes("nondeterministic") || label.includes("non-deterministic")) {
      return "non-deterministic";
    }
    return "deterministic";
  }

  function collectMachineCategories() {
    const presetButtons = Array.from(document.querySelectorAll('#preset-chips button[data-testid^="preset-"]'));
    const kindSelect = document.getElementById("struct-machine-kind");
    const nameSelect = document.getElementById("automaton-name");

    const cats = {
      deterministic: [],
      "non-deterministic": [],
      turing: [],
      saved: [],
    };

    for (const btn of presetButtons) {
      const cat = classifyPresetCategory(btn);
      cats[cat].push({
        id: btn.getAttribute("data-testid") || "",
        label: (btn.textContent || "").trim(),
        tag: cat === "deterministic" ? "Preset" : cat === "turing" ? "TM" : "NFA",
        active: !state.selectedSavedName && btn.classList.contains("is-active"),
        select: () => {
          state.selectedSavedName = "";
          btn.click();
          setMachineFlyoutOpen(false);
        },
      });
    }

    if (kindSelect) {
      const curKind = kindSelect.value;
      for (const opt of Array.from(kindSelect.options)) {
        const val = String(opt.value || "").toLowerCase();
        const text = (opt.textContent || opt.value || "").trim();
        if (val === "nfa" || val === "pda" || val === "statechart" || val === "grammar") {
          cats["non-deterministic"].push({
            id: "kind-" + val,
            label: text,
            tag: "Model",
            active: curKind === opt.value,
            select: () => {
              kindSelect.value = opt.value;
              kindSelect.dispatchEvent(new Event("change", { bubbles: true }));
              const compileBtn = document.getElementById("btn-compile");
              if (compileBtn) compileBtn.click();
              setMachineFlyoutOpen(false);
            },
          });
        } else if (val === "turing") {
          cats.turing.push({
            id: "kind-" + val,
            label: text,
            tag: "Model",
            active: curKind === opt.value,
            select: () => {
              kindSelect.value = opt.value;
              kindSelect.dispatchEvent(new Event("change", { bubbles: true }));
              const compileBtn = document.getElementById("btn-compile");
              if (compileBtn) compileBtn.click();
              setMachineFlyoutOpen(false);
            },
          });
        }
      }
    }

    if (nameSelect) {
      Array.from(nameSelect.options).forEach((opt, idx) => {
        const label = (opt.textContent || opt.value || "").trim();
        if (!label) return;
        const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
        const isActiveSaved = state.selectedSavedName
          ? state.selectedSavedName === opt.value
          : nameSelect.value === opt.value;
        cats.saved.push({
          id: "saved-" + idx + "-" + slug,
          label,
          tag: isActiveSaved ? "Active" : "Saved",
          active: isActiveSaved,
          select: () => {
            nameSelect.value = opt.value;
            state.selectedSavedName = opt.value;
            nameSelect.dispatchEvent(new Event("change", { bubbles: true }));
            const compileBtn = document.getElementById("btn-compile");
            if (compileBtn) compileBtn.click();
            updateMachinePickerLabel(cats);
            showToast("Selected machine: " + label);
            setMachineFlyoutOpen(false);
          },
        });
      });
    }

    if (cats["non-deterministic"].length === 0) {
      cats["non-deterministic"].push({
        id: "kind-nfa",
        label: "Nondeterministic Finite Automaton (NFA)",
        tag: "Model",
        active: false,
        select: () => {
          if (kindSelect) {
            kindSelect.value = "nfa";
            kindSelect.dispatchEvent(new Event("change", { bubbles: true }));
          }
          setMachineFlyoutOpen(false);
        },
      });
    }

    if (cats.turing.length === 0) {
      cats.turing.push({
        id: "kind-turing",
        label: "Turing Machine",
        tag: "Model",
        active: false,
        select: () => {
          if (kindSelect) {
            kindSelect.value = "turing";
            kindSelect.dispatchEvent(new Event("change", { bubbles: true }));
          }
          setMachineFlyoutOpen(false);
        },
      });
    }

    const hasActivePreset =
      cats.deterministic.some((i) => i.active)
      || cats["non-deterministic"].some((i) => i.active && i.id.startsWith("preset-"))
      || cats.turing.some((i) => i.active && i.id.startsWith("preset-"));
    if (hasActivePreset && !state.selectedSavedName) {
      for (const item of cats.saved) {
        item.active = false;
        item.tag = "Saved";
      }
    } else {
      let seenActiveSaved = false;
      for (const item of cats.saved) {
        if (item.active && !seenActiveSaved) {
          seenActiveSaved = true;
        } else if (item.active) {
          item.active = false;
          item.tag = "Saved";
        }
      }
    }

    return cats;
  }

  function positionMachineFlyout() {
    if (!machineFlyoutEl || !machinePickerBtnEl || machineFlyoutEl.hidden) return;
    const r = machinePickerBtnEl.getBoundingClientRect();
    const width = Math.min(280, window.innerWidth - 16);
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, Math.round(r.left)));
    const top = Math.min(window.innerHeight - 120, Math.max(8, Math.round(r.bottom + 6)));
    machineFlyoutEl.style.left = left + "px";
    machineFlyoutEl.style.top = top + "px";
    machineFlyoutEl.style.width = width + "px";
  }

  function setMachineFlyoutOpen(open) {
    state.machineFlyoutOpen = Boolean(open);
    if (machineFlyoutEl) machineFlyoutEl.hidden = !state.machineFlyoutOpen;
    if (machinePickerBtnEl) machinePickerBtnEl.setAttribute("aria-expanded", state.machineFlyoutOpen ? "true" : "false");
    if (state.machineFlyoutOpen) {
      renderMachineFlyout(true);
      positionMachineFlyout();
    }
  }

  function updateMachinePickerLabel(cats) {
    if (!machinePickerLabelEl) return;
    const resolved = cats || collectMachineCategories();
    const activePreset = resolved.deterministic.find((i) => i.active)
      || resolved["non-deterministic"].find((i) => i.active)
      || resolved.turing.find((i) => i.active);
    const nameSelect = document.getElementById("automaton-name");
    machinePickerLabelEl.textContent =
      state.selectedSavedName
      || (activePreset && activePreset.label)
      || (nameSelect && nameSelect.value)
      || "Select machine…";
  }

  function syncMachineFlyoutExpansion() {
    if (!machineFlyoutEl) return;
    for (const group of Array.from(machineFlyoutEl.querySelectorAll("[data-hs-cat]"))) {
      const catId = group.getAttribute("data-hs-cat") || "";
      const expanded = state.machineOpenCategory === catId;
      const catBtn = group.querySelector(".hs-machine-cat-btn");
      const listEl = group.querySelector(".hs-machine-cat-list");
      const chevronEl = group.querySelector("[data-hs-chevron]");
      if (catBtn) catBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
      if (chevronEl) chevronEl.textContent = expanded ? "▾" : "▸";
      if (listEl) listEl.hidden = !expanded;
    }
  }

  function renderMachineFlyout(forceRebuild) {
    const cats = collectMachineCategories();
    updateMachinePickerLabel(cats);
    if (!machineFlyoutEl) return;
    if (!forceRebuild && machineFlyoutEl.hidden) return;
    while (machineFlyoutEl.firstChild) machineFlyoutEl.removeChild(machineFlyoutEl.firstChild);

    const catDefs = [
      { id: "deterministic", label: "Deterministic" },
      { id: "non-deterministic", label: "Non-Deterministic" },
      { id: "turing", label: "Turing" },
      { id: "saved", label: "Saved / Live" },
    ];

    for (const def of catDefs) {
      const items = cats[def.id] || [];
      const expanded = state.machineOpenCategory === def.id;
      const catBtn = el("button", {
        type: "button",
        className: "hs-machine-cat-btn",
        "data-testid": "hs-machine-cat-" + def.id,
        "aria-expanded": expanded ? "true" : "false",
        onClick: (ev) => {
          ev.stopPropagation();
          state.machineOpenCategory = state.machineOpenCategory === def.id ? "" : def.id;
          syncMachineFlyoutExpansion();
        },
      }, [
        el("span", { text: `${def.label} (${items.length})` }),
        el("span", { "data-hs-chevron": "1", text: expanded ? "▾" : "▸" }),
      ]);
      const listEl = el("div", {
        className: "hs-machine-cat-list",
        role: "group",
        "aria-label": def.label,
        hidden: !expanded,
      });
      for (const item of items) {
        const itemTid = item.id.startsWith("preset-")
          ? "hs-machine-item-" + item.id.slice("preset-".length)
          : "hs-machine-item-" + item.id;
        listEl.appendChild(el("button", {
          type: "button",
          role: "menuitem",
          className: "hs-machine-item" + (item.active ? " is-active" : ""),
          "data-testid": itemTid,
          onClick: item.select,
        }, [
          el("span", { text: item.label }),
          el("span", { className: "hs-machine-item-tag", text: item.tag }),
        ]));
      }
      machineFlyoutEl.appendChild(el("div", { role: "presentation", "data-hs-cat": def.id }, [catBtn, listEl]));
    }
  }

  function mountBuildTabInSidePanel() {
    const inspector = document.getElementById("inspector-panel");
    const authorBar = document.querySelector(".nl-author-bar");
    const canvasToolbar = document.querySelector(".canvas-toolbar");
    if (!inspector || document.getElementById("tab-build")) return;

    const tablist = inspector.querySelector(".tablist");
    const tabBody = inspector.querySelector(".tab-body");
    if (!tablist || !tabBody) return;

    // Compact OpenCode tab labels while keeping all legacy DOM IDs intact
    const tabLabels = {
      "tab-spec": "Spec",
      "tab-omc": "OMC",
      "tab-debug": "Hooks",
      "tab-xray": "X-Ray",
    };
    for (const [id, label] of Object.entries(tabLabels)) {
      const tb = document.getElementById(id);
      if (tb) tb.textContent = label;
    }

    buildTabBtnEl = el("button", {
      type: "button",
      className: "tab-btn",
      role: "tab",
      id: "tab-build",
      "data-testid": "tab-build",
      "aria-selected": "false",
      "aria-controls": "panel-build",
      tabIndex: -1,
      text: "Author",
      onClick: () => setBuildTabActive(true),
      onKeydown: (ev) => {
        if (ev.key === "ArrowRight") {
          ev.preventDefault();
          const next = document.getElementById("tab-spec");
          if (next) {
            setBuildTabActive(false);
            next.click();
            next.focus();
          }
        } else if (ev.key === "ArrowLeft") {
          ev.preventDefault();
          const prev = document.getElementById("tab-xray");
          if (prev) {
            setBuildTabActive(false);
            prev.click();
            prev.focus();
          }
        }
      },
    });
    tablist.insertBefore(buildTabBtnEl, tablist.firstChild);

    const tabOrder = () => [buildTabBtnEl, ...LEGACY_TABS.map((tid) => document.getElementById("tab-" + tid)), document.getElementById("tab-inbox")].filter(Boolean);
    const activateRovingTab = (next) => {
      if (!next) return;
      if (next === buildTabBtnEl) {
        setInboxTabActive(false);
        setBuildTabActive(true);
      } else if (next.id === "tab-inbox") {
        setBuildTabActive(false);
        setInboxTabActive(true);
      } else {
        setBuildTabActive(false);
        setInboxTabActive(false);
        next.click();
      }
      next.focus();
    };
    tablist.addEventListener("keydown", (ev) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(ev.key)) return;
      const tabs = tabOrder();
      const idx = tabs.indexOf(ev.target);
      if (idx < 0) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      let nextIdx = idx;
      if (ev.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
      else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (ev.key === "Home") nextIdx = 0;
      else if (ev.key === "End") nextIdx = tabs.length - 1;
      activateRovingTab(tabs[nextIdx]);
    }, true);

    // Bridge roving arrow navigation from legacy boundary tabs into #tab-build
    const specBoundary = document.getElementById("tab-spec");
    if (specBoundary) {
      specBoundary.addEventListener("keydown", (ev) => {
        if (ev.key === "ArrowLeft") {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          setBuildTabActive(true);
          buildTabBtnEl.focus();
        }
      }, true);
    }
    const xrayBoundary = document.getElementById("tab-xray");
    if (xrayBoundary) {
      xrayBoundary.addEventListener("keydown", (ev) => {
        if (ev.key === "ArrowRight") {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          setBuildTabActive(false);
          setInboxTabActive(true);
          if (inboxTabBtnEl) inboxTabBtnEl.focus();
        }
      }, true);
    }

    // Unified Grouped Machine Selector (lives in #canvas-panel header — Focus #3, flyout portaled to body)
    machinePickerLabelEl = el("span", { className: "hs-machine-picker-label", text: "Select machine…" });
    machinePickerBtnEl = el("button", {
      type: "button",
      id: "hs-machine-picker-btn",
      className: "hs-machine-picker-btn",
      "data-testid": "hs-machine-picker-btn",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      title: "Select machine or preset (Deterministic / Non-Deterministic / Turing / Saved)",
      onClick: (ev) => {
        ev.stopPropagation();
        setMachineFlyoutOpen(!state.machineFlyoutOpen);
      },
    }, [machinePickerLabelEl, ICONS.chevronDown()]);

    machineFlyoutEl = el("div", {
      id: "hs-machine-flyout",
      className: "hs-machine-flyout",
      "data-testid": "hs-machine-flyout",
      role: "menu",
      hidden: true,
      onKeydown: (ev) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(ev.key)) return;
        const buttons = Array.from(machineFlyoutEl.querySelectorAll("button")).filter(
          (b) => !b.closest("[hidden]"),
        );
        if (buttons.length === 0) return;
        ev.preventDefault();
        const idx = buttons.indexOf(document.activeElement);
        let nextIdx = 0;
        if (ev.key === "ArrowDown") nextIdx = idx < 0 ? 0 : (idx + 1) % buttons.length;
        else if (ev.key === "ArrowUp") nextIdx = idx <= 0 ? buttons.length - 1 : idx - 1;
        else if (ev.key === "End") nextIdx = buttons.length - 1;
        buttons[nextIdx].focus();
      },
    });
    document.body.appendChild(machineFlyoutEl);

    const machineSelectorWrap = el("div", {
      id: "hs-machine-selector",
      className: "hs-machine-selector",
      "data-testid": "hs-machine-selector",
    }, [machinePickerBtnEl]);

    const c4MachineSlot = document.getElementById("hs-band2-machine");
    if (c4MachineSlot) c4MachineSlot.appendChild(machineSelectorWrap);

    document.addEventListener("click", (ev) => {
      if (!machineFlyoutEl || machineFlyoutEl.hidden) return;
      const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
      if (path.includes(machineSelectorWrap) || path.includes(machineFlyoutEl)) return;
      if (ev.target instanceof Node && (machineSelectorWrap.contains(ev.target) || machineFlyoutEl.contains(ev.target))) return;
      setMachineFlyoutOpen(false);
    });
    window.addEventListener("resize", positionMachineFlyout);
    window.addEventListener("scroll", positionMachineFlyout, true);
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && machineFlyoutEl && !machineFlyoutEl.hidden) setMachineFlyoutOpen(false);
    });

    // Group 1 inside Side Panel Authoring container: Machine Setup (checks + compile + hidden legacy DOM hooks)
    const checksActionRow = el("div", { className: "hs-checks-action-row" });
    const livenessBadge = document.getElementById("liveness-badge");
    const compileBtn = document.getElementById("btn-compile");
    if (livenessBadge) checksActionRow.appendChild(livenessBadge);
    if (compileBtn) checksActionRow.appendChild(compileBtn);

    const group1Body = el("div", { className: "hs-sp-group-body" }, [checksActionRow]);
    const nameSelect = document.getElementById("automaton-name");
    const presetChips = document.getElementById("preset-chips");
    if (nameSelect) {
      nameSelect.classList.add("hs-sr-select");
      group1Body.appendChild(nameSelect);
    }
    if (presetChips) group1Body.appendChild(presetChips);

    const groupMachine = el("details", {
      className: "hs-sp-group",
      "data-testid": "hs-group-machine",
      open: true,
    }, [
      el("summary", { className: "hs-sp-summary", text: "Machine Setup" }),
      group1Body,
    ]);

    // Group 2: Structure Builder (reparents intact .nl-author-bar / #nl-input)
    const group2Body = el("div", { className: "hs-sp-group-body" });
    if (authorBar) {
      authorBar.classList.remove("is-collapsed");
      group2Body.appendChild(authorBar);
    }
    const groupStructure = el("details", {
      className: "hs-sp-group",
      "data-testid": "hs-group-structure",
      open: true,
    }, [
      el("summary", { className: "hs-sp-summary", text: "Structure Builder" }),
      group2Body,
    ]);

    // Group 3: Canvas Controls (reparents intact .canvas-toolbar out of #canvas-panel)
    const group3Body = el("div", { className: "hs-sp-group-body" });
    if (canvasToolbar) group3Body.appendChild(canvasToolbar);
    canvasC4NoteEl = el("p", {
      className: "hs-canvas-c4-note",
      text: "Canvas controls activate on the Automaton level.",
      hidden: Boolean(state.c4ZoomedIntoAutomaton),
    });
    group3Body.appendChild(canvasC4NoteEl);
    const groupCanvas = el("details", {
      className: "hs-sp-group",
      "data-testid": "hs-group-canvas",
      open: true,
    }, [
      el("summary", { className: "hs-sp-summary", text: "Canvas Controls" }),
      group3Body,
    ]);

    const authoringOuter = el("div", {
      className: "hs-sp-outer-group",
      role: "group",
      "aria-label": "Authoring controls",
    }, [groupMachine, groupStructure, groupCanvas]);

    buildPanelEl = el("div", {
      className: "tabpanel",
      role: "tabpanel",
      id: "panel-build",
      "data-testid": "panel-build",
      "aria-labelledby": "tab-build",
      hidden: true,
    }, [
      el("div", { className: "hs-sp-outer-label", text: "Authoring" }),
      authoringOuter,
    ]);
    tabBody.insertBefore(buildPanelEl, tabBody.firstChild);

    // Mount Author button inside Band 2 (#hs-band2-author) to expand 2-Panel -> Author tab
    const labelSpan = el("span", { text: "Author" });
    authorToggleBtnEl = el("button", {
      type: "button",
      id: "hs-btn-author-toggle",
      className: "hs-c4-btn hs-author-toggle",
      "data-testid": "hs-btn-author-toggle",
      "aria-expanded": "false",
      title: "Open Side Panel to Author & Build groups",
      onClick: () => {
        if (rootEl.getAttribute("data-panels") !== "1" && state.buildTabActive) {
          setPanels(1);
        } else {
          openBuildTab();
        }
      },
    }, [ICONS.sliders(), labelSpan]);
    const slot = document.getElementById("hs-band2-author");
    if (slot) slot.appendChild(authorToggleBtnEl);

    // Deactivate Author tab whenever app.js activates any of the 4 legacy tabs
    const tabObserver = new MutationObserver(() => {
      const anyLegacySelected = LEGACY_TABS.some(
        (tid) => document.getElementById("tab-" + tid)?.getAttribute("aria-selected") === "true",
      );
      if (anyLegacySelected && state.buildTabActive) setBuildTabActive(false);
      if (anyLegacySelected && inboxTabActive) setInboxTabActive(false);
    });
    for (const tid of LEGACY_TABS) {
      const tb = document.getElementById("tab-" + tid);
      if (tb) {
        tb.addEventListener("click", () => {
          setBuildTabActive(false);
          setInboxTabActive(false);
        });
        tabObserver.observe(tb, { attributes: true, attributeFilter: ["aria-selected"] });
      }
    }

    // Keep unified grouped machine selector label synced; clear stale saved selection when preset changes externally
    let lastActivePresetId = document.querySelector('#preset-chips button.is-active[data-testid^="preset-"]')?.getAttribute("data-testid") || "";
    const syncTargets = [presetChips, nameSelect, document.getElementById("struct-machine-kind")].filter(Boolean);
    const syncObs = new MutationObserver(() => {
      const curActivePresetId = document.querySelector('#preset-chips button.is-active[data-testid^="preset-"]')?.getAttribute("data-testid") || "";
      if (curActivePresetId && curActivePresetId !== lastActivePresetId) {
        state.selectedSavedName = "";
      }
      lastActivePresetId = curActivePresetId;
      renderMachineFlyout(false);
    });
    for (const target of syncTargets) syncObs.observe(target, { childList: true, subtree: true, attributes: true });
    if (nameSelect) nameSelect.addEventListener("change", () => renderMachineFlyout(false));

    // Keep #time-travel-bar current step marked as non-button aria-current="step" (guarded against observer loop)
    const ttBar = document.getElementById("time-travel-bar");
    const syncTtCurrent = () => {
      if (!ttBar) return;
      for (const btn of Array.from(ttBar.querySelectorAll(".chip"))) {
        if (btn.classList.contains("is-active")) {
          if (btn.getAttribute("aria-current") !== "step") btn.setAttribute("aria-current", "step");
        } else if (btn.hasAttribute("aria-current")) {
          btn.removeAttribute("aria-current");
        }
      }
    };
    if (ttBar) {
      new MutationObserver(syncTtCurrent).observe(ttBar, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
      syncTtCurrent();
    }

    // Deterministic Mermaid stateDiagram-v2 -> genuine Moore Colang v0 (.co) formatter
    function sanitizeColangIdent(raw, fallback) {
      const cleaned = String(raw || "").trim().replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^[^A-Za-z_]+/, "");
      return cleaned || fallback;
    }

    function sanitizeColangEvent(raw) {
      const cleaned = String(raw || "").trim().replace(/:/g, "_").replace(/[^A-Za-z0-9_.+-]+/g, "_").replace(/^_+|_+$/g, "");
      return cleaned || "step";
    }

    function formatColangOutput(raw) {
      const str = String(raw === undefined || raw === null ? "" : raw).trim();
      if (!str) return "idle";
      if (/^[A-Za-z0-9_.-]+$/.test(str)) return str;
      return JSON.stringify(str);
    }

    function collectDomStateOutputs() {
      const map = new Map();
      const qToId = new Map();
      for (const node of Array.from(document.querySelectorAll("#svg-stage .svg-node[data-state-id]"))) {
        const sid = (node.getAttribute("data-state-id") || "").trim();
        const aria = node.getAttribute("aria-label") || "";
        const m = /^State\s+(q[₀-₉]+)\s+\(/i.exec(aria);
        if (sid && m) qToId.set(m[1], sid);
        const outM = /,\s*output\s+(.+?)(?:,\s*active)?$/i.exec(aria);
        if (sid && outM && outM[1].trim()) map.set(sid, outM[1].trim());
      }
      const rows = Array.from(document.querySelectorAll("#output-table-wrap tbody tr"));
      for (const row of rows) {
        const cells = row.querySelectorAll("td");
        if (cells.length < 2) continue;
        const rawLabel = (cells[0].textContent || "").trim();
        const rawOut = (cells[1].textContent || "").trim();
        const id = rawLabel.includes("·")
          ? rawLabel.split("·").pop().trim()
          : (qToId.get(rawLabel) || rawLabel);
        if (id && rawOut) map.set(id, rawOut);
      }
      return map;
    }

    function mermaidToColang(mermaidText, opts) {
      const cfg = opts || {};
      const lines = String(mermaidText || "").replace(/\r\n?/g, "\n").split("\n");
      let initial = "";
      const acceptSet = new Set();
      const stateOrder = [];
      const seenStates = new Set();
      const gateSet = new Set();
      const edgesByState = new Map();
      const addState = (rawId) => {
        const sid = sanitizeColangIdent(rawId, "S0");
        if (!seenStates.has(sid)) {
          seenStates.add(sid);
          stateOrder.push(sid);
        }
        return sid;
      };
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === "stateDiagram-v2") continue;
        const initMatch = /^\[\*\]\s*-->\s*([A-Za-z0-9_.:-]+)$/.exec(trimmed);
        if (initMatch) {
          initial = addState(initMatch[1]);
          continue;
        }
        const accMatch = /^([A-Za-z0-9_.:-]+)\s*-->\s*\[\*\]$/.exec(trimmed);
        if (accMatch) {
          acceptSet.add(addState(accMatch[1]));
          continue;
        }
        const edgeMatch = /^([A-Za-z0-9_.:-]+)\s*-->\s*([A-Za-z0-9_.:-]+)\s*:\s*(.+)$/.exec(trimmed);
        if (edgeMatch) {
          const fromId = addState(edgeMatch[1]);
          const toId = addState(edgeMatch[2]);
          let label = edgeMatch[3].trim();
          const hasBp = /\(BP\)\s*$/i.test(label);
          if (hasBp) {
            label = label.replace(/\s*\(BP\)\s*$/i, "").trim();
            gateSet.add(fromId);
          }
          let guardPart = "";
          const gMatch = /\[([^\]]+)\]\s*$/.exec(label);
          if (gMatch) {
            guardPart = sanitizeColangEvent(gMatch[1]);
            label = label.slice(0, gMatch.index).trim();
          }
          const evBase = sanitizeColangEvent(label);
          const list = edgesByState.get(fromId) || [];
          const used = new Set(list.map((e) => e.event));
          let ev = evBase;
          if (used.has(ev)) {
            const stem = guardPart ? `${evBase}.${guardPart}` : evBase;
            ev = guardPart ? stem : `${stem}.${list.length + 1}`;
            let n = 2;
            while (used.has(ev)) ev = `${stem}.${n++}`;
          }
          list.push({ event: ev, to: toId, bp: hasBp });
          edgesByState.set(fromId, list);
        }
      }
      if (stateOrder.length === 0) return String(mermaidText || "");
      if (!initial) initial = stateOrder[0];
      const outputMap = cfg.outputs instanceof Map ? cfg.outputs : new Map();
      const rawName = cfg.machineName || "moore_automaton";
      const machineName = sanitizeColangIdent(String(rawName).toLowerCase().replace(/[^a-z0-9_]+/g, "_"), "moore_automaton");
      const alphabet = [];
      const seenEv = new Set();
      const outputs = [];
      const seenOut = new Set();
      const stateOutputs = new Map();
      for (const sid of stateOrder) {
        const outVal = outputMap.has(sid) ? outputMap.get(sid) : (acceptSet.has(sid) ? "done" : "idle");
        const formatted = formatColangOutput(outVal);
        stateOutputs.set(sid, formatted);
        if (!seenOut.has(formatted)) {
          seenOut.add(formatted);
          outputs.push(formatted);
        }
        for (const edge of edgesByState.get(sid) || []) {
          if (!seenEv.has(edge.event)) {
            seenEv.add(edge.event);
            alphabet.push(edge.event);
          }
        }
      }
      if (alphabet.length === 0) alphabet.push("step");
      const out = [
        `machine ${machineName} kind moore:`,
        `  alphabet [${alphabet.join(", ")}]`,
        `  outputs [${outputs.join(", ")}]`,
      ];
      for (const sid of stateOrder) {
        out.push(`  flow ${sid}:`);
        out.push(`    output ${stateOutputs.get(sid)}`);
        if (sid === initial) out.push("    kind initial");
        else if (acceptSet.has(sid)) out.push("    kind accept");
        else if (gateSet.has(sid)) out.push("    kind gate");
        for (const edge of edgesByState.get(sid) || []) {
          const action = edge.bp ? "breakpoint" : "log";
          out.push(`    match ${edge.event} -> ${edge.to} execute ${action}`);
        }
      }
      return out.join("\n");
    }

    // Rename legacy "Mermaid stateDiagram-v2" UI copy & render genuine Moore Colang (.co) spec
    const specPanel = document.getElementById("panel-spec");
    const normalizeSpecLabels = () => {
      if (!specPanel) return;
      for (const h of Array.from(specPanel.querySelectorAll(".subcard-title"))) {
        if (h.textContent && h.textContent.includes("Mermaid")) {
          h.textContent = "State · Moore Colang";
        }
      }
      const domOutputs = collectDomStateOutputs();
      const nameSel = document.getElementById("automaton-name");
      const machineName = (nameSel && nameSel.value) || "moore_automaton";
      for (const pre of Array.from(specPanel.querySelectorAll("pre.code-block"))) {
        if (pre.textContent && pre.textContent.trimStart().startsWith("stateDiagram-v2")) {
          pre.textContent = mermaidToColang(pre.textContent, { machineName, outputs: domOutputs });
        }
      }
      for (const b of Array.from(specPanel.querySelectorAll("button"))) {
        if (b.textContent === "Copy Mermaid" || (b.textContent === "Copy State" && b.dataset.hsCopyPatched !== "1")) {
          b.textContent = "Copy State";
          if (b.dataset.hsCopyPatched !== "1") {
            b.dataset.hsCopyPatched = "1";
            b.addEventListener("click", (ev) => {
              ev.preventDefault();
              ev.stopImmediatePropagation();
              const card = b.closest(".subcard");
              const pre = card ? card.querySelector("pre.code-block") : null;
              const text = pre ? pre.textContent || "" : "";
              if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
                navigator.clipboard.writeText(text).then(
                  () => showToast("Copied State spec"),
                  () => showToast("Clipboard unavailable", true),
                );
              } else {
                showToast("Clipboard unavailable", true);
              }
            }, true);
          }
        }
      }
    };
    if (specPanel) {
      new MutationObserver(normalizeSpecLabels).observe(specPanel, { childList: true, subtree: true });
      normalizeSpecLabels();
    }

    renderMachineFlyout();
    syncAuthorToggleAria();
  }

  // ---- Interactive C4 Click-Down & Zoom-Back-Up Mechanism ----
  let c4BarEl = null;
  let c4StageEl = null;
  let c4BreadcrumbsEl = null;
  let c4UpBtn = null;
  let c4DownBtn = null;

  function fallbackC4Tree() {
    const t = activeThread();
    return {
      id: "c4:root",
      level: "context",
      label: "Context",
      children: [
        {
          id: "c4:context:moore",
          level: "harness",
          label: "Moore Workbench",
          subtitle: `${state.threads.length} threads`,
          children: state.threads.map((th) => ({
            id: "c4:thread:" + th.id,
            level: "thread",
            label: th.name,
            subtitle: `${th.linkedProjects.length} linked projects · ${th.sessions.length} sessions`,
            children: th.sessions.map((s) => ({
              id: "c4:session:" + s.id,
              level: "session",
              label: s.title,
              subtitle: `Depth 0 Orchestrator · ${harnessLabel(s.harness)}`,
              children: Array.isArray(s.subagents) && s.subagents.length > 0
                ? s.subagents.map((sub) => ({
                    id: "c4:subagent:" + sub.id,
                    level: "subagent",
                    label: sub.role,
                    subtitle: `Subagent Layer d${sub.depth} · ${sub.status}`,
                    children: [
                      {
                        id: "c4:automaton:" + sub.id,
                        level: "automaton",
                        label: "Automaton",
                        subtitle: `Moore state machine · ${sub.role}`,
                        children: [
                          {
                            id: "c4:state:" + sub.id + ":active",
                            level: "state",
                            label: "State",
                            subtitle: "Active Moore state",
                            children: [],
                          },
                        ],
                      },
                    ],
                  }))
                : [
                    {
                      id: "c4:automaton:" + s.id,
                      level: "automaton",
                      label: "Automaton",
                      subtitle: `Moore state machine · ${s.title}`,
                      children: [
                        {
                          id: "c4:state:" + s.id + ":active",
                          level: "state",
                          label: "State",
                          subtitle: "Active Moore state",
                          children: [],
                        },
                      ],
                    },
                  ],
            })),
          })),
        },
        {
          id: "c4:thread:" + t.id,
          level: "thread",
          label: t.name,
          subtitle: t.linkedProjects.join(" · "),
          children: [],
        },
      ],
    };
  }

  function readC4NodeIdFromUrl() {
    try {
      return new URLSearchParams(window.location.search).get("c4") || "";
    } catch {
      return "";
    }
  }

  function syncC4Url(nodeId) {
    try {
      if (!window.history || typeof window.history.replaceState !== "function") return;
      const url = new URL(window.location.href);
      if (nodeId) url.searchParams.set("c4", nodeId);
      else url.searchParams.delete("c4");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    } catch {}
  }

  function c4SubtitleFor(node) {
    if (node && typeof node.subtitle === "string" && node.subtitle) return node.subtitle;
    const count =
      node && typeof node.childCount === "number"
        ? node.childCount
        : node && Array.isArray(node.children)
          ? node.children.length
          : 0;
    if (count > 0) return `${count} child node${count === 1 ? "" : "s"} · Click to zoom in`;
    return "Click to zoom in";
  }

  function adaptC4Node(node, children) {
    if (!node) return null;
    const out = {
      ...node,
      label: humanC4Title(node),
      children: [],
    };
    const list = Array.isArray(children) ? children : Array.isArray(node.children) ? node.children : [];
    out.children = list.map((child) => adaptC4Node(child));
    out.subtitle = c4SubtitleFor({ ...node, children: out.children });
    return out;
  }

  function findNodeWithPath(root, id, trail) {
    if (!root) return null;
    const path = (trail || []).concat(root);
    if (root.id === id) return path;
    for (const ch of root.children || []) {
      const found = findNodeWithPath(ch, id, path);
      if (found) return found;
    }
    return null;
  }

  function harnessFamilyFromId(raw) {
    const id = String(raw || "").toLowerCase();
    if (id.includes("claude") || id.includes("anthropic") || id.includes("omc")) return "anthropic";
    if (id.includes("codex") || id.includes("omx")) return "codex";
    if (id.includes("opencode") || id.includes("omo")) return "opencode";
    if (id.includes("antigravity") || id.includes("google") || id.includes("agy")) return "google";
    return "moore";
  }

  function subagentFromC4Node(node) {
    const children = Array.isArray(node.children) ? node.children : [];
    return {
      id: String((node.metadata && node.metadata.subagentId) || node.name || node.id),
      role: node.name || node.label || "subagent",
      harness: harnessFamilyFromId(node.metadata && node.metadata.harnessId),
      depth: Number(node.metadata && node.metadata.depth) || 1,
      status: "idle",
      rows: [],
      children: children.filter((ch) => ch.level === "subagent").map(subagentFromC4Node),
    };
  }

  function hydrateThreadsFromC4Tree(root) {
    const threadNodes = [];
    const walk = (node) => {
      if (!node) return;
      if (node.level === "thread") threadNodes.push(node);
      for (const ch of node.children || []) walk(ch);
    };
    walk(root);
    if (threadNodes.length === 0) return;
    const threads = threadNodes.map((th) => {
      const linkedRaw = th.metadata && Array.isArray(th.metadata.linkedProjects) ? th.metadata.linkedProjects : [];
      const sessions = (th.children || [])
        .filter((ch) => ch.level === "session")
        .map((ses) => {
          const harness = harnessFamilyFromId(ses.metadata && ses.metadata.harnessId);
          return {
            id: String((ses.metadata && ses.metadata.sessionId) || ses.name || ses.id),
            title: ses.name || ses.shortLabel || ses.id,
            harness,
            depth: 0,
            isOrchestrator: true,
            status: ses.state ? "running" : "idle",
            preview: `C4 session · ${harnessLabel(harness)}`,
            expanded: false,
            subagents: (ses.children || []).filter((ch) => ch.level === "subagent").map(subagentFromC4Node),
          };
        });
      return {
        id: String((th.metadata && th.metadata.threadId) || th.name || th.id),
        name: th.name || th.shortLabel || "thread",
        linkedProjects: linkedRaw.length > 0 ? linkedRaw.map(String) : [String(th.name || "default")],
        sessions,
      };
    });
    state.threads = threads;
    if (!state.threads.some((t) => t.id === state.activeThreadId)) {
      state.activeThreadId = state.threads[0].id;
    }
    renderThreadsTabs();
    updateC4OwnerFrameOnCanvas();
  }

  function currentC4Node() {
    return state.c4CurrentNode || state.c4Root || fallbackC4Tree();
  }

  function currentOwnerLabel() {
    if (state.c4Path.length >= 2) {
      return state.c4Path[state.c4Path.length - 2].label;
    }
    const t = activeThread();
    return t ? `${t.name} · ${t.sessions[0]?.title || "Orchestrator"}` : "Moore Context";
  }

  function updateC4OwnerFrameOnCanvas() {
    const svgStage = document.getElementById("svg-stage");
    if (!svgStage || !window.MooreCanvas) return;
    // Collapse panel + stage + dashed owner frame into one hairline when there is only one owner.
    svgStage.classList.toggle("has-single-owner", state.threads.length <= 1);
    const svg = svgStage.querySelector("svg.automaton-svg");
    if (!svg) return;
    const frame = svg.querySelector(".layer-c4-frame");
    if (!frame) return;
    while (frame.firstChild) frame.removeChild(frame.firstChild);
    const vw = Number(svg.getAttribute("data-vw")) || 880;
    const vh = Number(svg.getAttribute("data-vh")) || 430;
    const margin = 12;
    const owner = currentOwnerLabel();
    const tagText = `Owner: ${owner}`;
    const tagW = Math.max(78, tagText.length * 6.3 + 16);
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("class", "svg-c4-owner-frame");
    rect.setAttribute("x", String(margin));
    rect.setAttribute("y", String(margin));
    rect.setAttribute("width", String(vw - margin * 2));
    rect.setAttribute("height", String(vh - margin * 2));
    rect.setAttribute("rx", "10");
    rect.setAttribute("fill", "none");
    rect.setAttribute("stroke", "var(--border-strong, #B8AF9E)");
    rect.setAttribute("stroke-width", "1");
    rect.setAttribute("stroke-dasharray", "5 4");
    rect.setAttribute("opacity", "0.78");
    const tagG = document.createElementNS(SVG_NS, "g");
    tagG.setAttribute("class", "svg-c4-owner-tag");
    tagG.setAttribute("transform", `translate(${margin + 12}, ${margin})`);
    const tagBg = document.createElementNS(SVG_NS, "rect");
    tagBg.setAttribute("x", "0");
    tagBg.setAttribute("y", "-9");
    tagBg.setAttribute("width", String(tagW));
    tagBg.setAttribute("height", "18");
    tagBg.setAttribute("rx", "4");
    tagBg.setAttribute("fill", "var(--svg-stage-bg, #F8F5EC)");
    tagBg.setAttribute("stroke", "var(--divider-hairline, #DFD9CC)");
    tagBg.setAttribute("stroke-width", "1");
    const tagTxt = document.createElementNS(SVG_NS, "text");
    tagTxt.setAttribute("x", "8");
    tagTxt.setAttribute("y", "3.5");
    tagTxt.setAttribute("fill", "var(--text-muted, #5C564E)");
    tagTxt.setAttribute("font-size", "10.5");
    tagTxt.setAttribute("font-family", "var(--font-mono, ui-monospace, monospace)");
    tagTxt.textContent = tagText;
    tagG.appendChild(tagBg);
    tagG.appendChild(tagTxt);
    frame.appendChild(rect);
    frame.appendChild(tagG);
  }

  function ensureC4PathSynced() {
    const root = state.c4Root || fallbackC4Tree();
    if (!state.c4Root) state.c4Root = root;
    if (state.c4ZoomedIntoAutomaton) {
      const hasAutomatonTail =
        state.c4Path.length >= 2 &&
        (state.c4Path[state.c4Path.length - 1].level === "automaton" ||
          state.c4Path[state.c4Path.length - 1].level === "state");
      if (!hasAutomatonTail) {
        const lineage = buildPopulatedLineage(root);
        state.c4Path = lineage.length > 0 ? lineage : [{ id: root.id, level: "context", label: "Context" }];
        const lastNode = findNodeById(root, state.c4Path[state.c4Path.length - 1].id);
        const autChild = lastNode && Array.isArray(lastNode.children)
          ? lastNode.children.find((ch) => ch.level === "automaton") || lastNode.children[0]
          : null;
        state.c4Path.push({
          id: autChild ? autChild.id : "c4:automaton:active",
          level: "automaton",
          label: "Automaton",
        });
      }
    }
    return state.c4Path;
  }

  function scrollC4BreadcrumbsToEnd() {
    if (c4BreadcrumbsEl && c4BreadcrumbsEl.scrollWidth > c4BreadcrumbsEl.clientWidth) {
      c4BreadcrumbsEl.scrollLeft = c4BreadcrumbsEl.scrollWidth;
    }
  }

  function renderC4Bar() {
    if (!c4BreadcrumbsEl) return;
    while (c4BreadcrumbsEl.firstChild) c4BreadcrumbsEl.removeChild(c4BreadcrumbsEl.firstChild);

    const crumbs = ensureC4PathSynced();
    const compact = crumbs.length > 3;
    const visibleIndices = compact
      ? [0, crumbs.length - 2, crumbs.length - 1]
      : crumbs.map((_, idx) => idx);

    visibleIndices.forEach((idx, pos) => {
      const crumb = crumbs[idx];
      if (pos > 0) {
        if (compact && pos === 1) {
          c4BreadcrumbsEl.appendChild(el("span", { className: "hs-c4-sep hs-c4-ellipsis", text: "…" }));
        }
        c4BreadcrumbsEl.appendChild(el("span", { className: "hs-c4-sep", text: "›" }));
      }
      const isCurrent = idx === crumbs.length - 1;
      c4BreadcrumbsEl.appendChild(el("button", {
        type: "button",
        className: "hs-c4-crumb" + (isCurrent ? " is-current" : ""),
        "data-testid": "hs-c4-crumb-" + idx,
        "aria-current": isCurrent ? "location" : undefined,
        title: `${crumb.label} — C4 path: ${crumbs.map((c) => c.label).join(" › ")}`,
        text: crumb.label,
        onClick: () => jumpC4ToIndex(idx),
      }));
    });
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(scrollC4BreadcrumbsToEnd);
    }

    if (c4UpBtn) c4UpBtn.disabled = !state.c4ZoomedIntoAutomaton && crumbs.length <= 1;
    if (c4DownBtn) {
      const node = currentC4Node();
      const hasChildren = Array.isArray(node && node.children) && node.children.length > 0;
      c4DownBtn.disabled = state.c4ZoomedIntoAutomaton || !hasChildren;
    }
  }

  function humanC4Title(node) {
    if (!node) return "System Context";
    if (node.id === "c4:root") return "System Context · All Harnesses";
    if (typeof node.name === "string" && node.name.trim()) return node.name.trim();
    if (typeof node.label === "string" && node.label.trim()) return node.label.trim();
    const raw = String(node.id || "").replace(/^c4:(context|harness|thread|session|automaton|state):/, "");
    return raw.replace(/[-_:]+/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()) || "Node";
  }

  const CONTEXT_TO_ADAPTER = {
    "oh-my-openagent": "oh-my-openagent-tui",
    opencode: "opencode-tui",
    claude: "claude-code-tui",
    codex: "codex-tui",
    antigravity: "antigravity-gui",
    openclaw: "openclaw-tui",
    hermes: "hermes-tui",
  };

  function resolveAdapterHarnessId(child) {
    if (child && child.metadata && child.metadata.harnessId) return child.metadata.harnessId;
    if (child && Array.isArray(child.children) && child.children[0]) {
      const firstHarness = child.children[0];
      if (firstHarness.metadata && firstHarness.metadata.harnessId) return firstHarness.metadata.harnessId;
      const rawChild = String(firstHarness.id || "").replace(/^c4:harness:/, "");
      if (rawChild) return rawChild;
    }
    const raw = String((child && child.id) || "").replace(/^c4:(context|harness):/, "");
    return CONTEXT_TO_ADAPTER[raw] || raw;
  }

  function buildPopulatedLineage(root) {
    if (!root) return [];
    const path = [{ id: root.id, level: root.level || "context", label: "Context" }];
    let cur = root;
    while (cur && Array.isArray(cur.children) && cur.children.length > 0) {
      const next =
        cur.children.find((ch) => !(ch.metadata && ch.metadata.connected === false) && ch.kind !== "extension-slot" && Array.isArray(ch.children) && ch.children.length > 0) ||
        cur.children.find((ch) => ch.level === "automaton") ||
        cur.children.find((ch) => !(ch.metadata && ch.metadata.connected === false) && ch.kind !== "extension-slot");
      if (!next || next.level === "automaton" || next.level === "state") break;
      path.push({ id: next.id, level: next.level, label: humanC4Title(next) });
      cur = next;
    }
    return path;
  }

  function renderC4Stage() {
    const svgStage = document.getElementById("svg-stage");
    const stepper = document.querySelector(".stepper-dock");
    const tables = document.querySelector(".moore-tables-grid");
    const canvasToolbar = document.querySelector(".canvas-toolbar");
    if (!c4StageEl || !svgStage) return;

    // Canvas authoring toolbar only applies on the Automaton level, never while zoomed out in C4.
    if (canvasToolbar) canvasToolbar.hidden = !state.c4ZoomedIntoAutomaton;
    if (canvasC4NoteEl) canvasC4NoteEl.hidden = Boolean(state.c4ZoomedIntoAutomaton);

    if (state.c4ZoomedIntoAutomaton) {
      c4StageEl.hidden = true;
      svgStage.hidden = false;
      if (stepper) stepper.hidden = false;
      if (tables) tables.hidden = false;
      updateC4OwnerFrameOnCanvas();
      renderC4Bar();
      return;
    }

    svgStage.hidden = true;
    if (stepper) stepper.hidden = true;
    if (tables) tables.hidden = true;
    c4StageEl.hidden = false;

    const node = currentC4Node();
    const children = Array.isArray(node.children) ? node.children : [];
    while (c4StageEl.firstChild) c4StageEl.removeChild(c4StageEl.firstChild);

    c4StageEl.appendChild(el("span", { className: "hs-c4-owner-tag", text: `Owner: ${currentOwnerLabel()}` }));
    c4StageEl.appendChild(el("div", { className: "hs-c4-stage-head" }, [
      el("h2", { className: "hs-c4-stage-title", text: humanC4Title(node) }),
      el("span", { className: "hs-c4-stage-meta", text: `C4 Level: ${(node.level || "context").toUpperCase()} · ${children.length} child nodes` }),
    ]));

    const grid = el("div", { className: "hs-c4-grid" });
    children.forEach((child) => {
      const isSelected = state.c4SelectedChildId === child.id;
      const isDisconnected = Boolean(child.metadata && child.metadata.connected === false) || child.kind === "extension-slot";
      const displayName = humanC4Title(child);
      if (isDisconnected) {
        const harnessId = resolveAdapterHarnessId(child);
        grid.appendChild(el("div", {
          className: "hs-c4-card is-disconnected",
          "data-testid": "hs-c4-card-" + child.id,
        }, [
          el("span", { className: "hs-c4-card-level", text: `${child.level || "context"} · Disconnected` }),
          el("span", { className: "hs-c4-card-title", text: displayName }),
          el("span", { className: "hs-c4-card-sub", text: "No live session attached yet." }),
          el("div", { className: "hs-c4-card-actions" }, [
            el("button", {
              type: "button",
              className: "btn btn-sm",
              "data-testid": "hs-c4-attach-" + child.id,
              text: "Attach",
              onClick: async () => {
                try {
                  const res = await fetch("/api/harnesses/debug/attach", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ harnessId, sessionId: `hs-${harnessId}` }),
                  });
                  if (res.ok) {
                    showToast(`Attached ${displayName}`);
                    await hydrateC4FromApi();
                    state.c4ZoomedIntoAutomaton = true;
                    renderC4Stage();
                  } else {
                    showToast(`No adapter for ${displayName} — jumping to active`, true);
                    state.c4ZoomedIntoAutomaton = true;
                    renderC4Stage();
                  }
                } catch {
                  showToast(`Attach unavailable — jumping to active`, true);
                  state.c4ZoomedIntoAutomaton = true;
                  renderC4Stage();
                }
              },
            }),
            el("button", {
              type: "button",
              className: "btn btn-sm btn-primary",
              text: "Jump to Active",
              onClick: () => {
                state.c4ZoomedIntoAutomaton = true;
                renderC4Stage();
              },
            }),
          ]),
        ]));
        return;
      }

      grid.appendChild(el("button", {
        type: "button",
        className: "hs-c4-card" + (isSelected ? " is-selected" : ""),
        "data-testid": "hs-c4-card-" + child.id,
        onClick: () => {
          state.c4SelectedChildId = child.id;
          drillDownC4(child);
        },
      }, [
        el("span", { className: "hs-c4-card-level", text: `${child.level || "node"} · Active` }),
        el("span", { className: "hs-c4-card-title", text: displayName }),
        el("span", { className: "hs-c4-card-sub", text: child.subtitle || (Array.isArray(child.children) ? `${child.children.length} child node${child.children.length === 1 ? "" : "s"} · Click to zoom in` : "Click to zoom in") }),
      ]));
    });

    if (children.length === 0) {
      grid.appendChild(el("div", { className: "hs-c4-card is-disconnected" }, [
        el("span", { className: "hs-c4-card-level", text: "automaton" }),
        el("span", { className: "hs-c4-card-title", text: "Open Active Moore Automaton" }),
        el("span", { className: "hs-c4-card-sub", text: "No sub-nodes here — jump directly to the live populated automaton." }),
        el("div", { className: "hs-c4-card-actions" }, [
          el("button", {
            type: "button",
            className: "btn btn-sm btn-primary",
            text: "Jump to Active",
            onClick: () => { state.c4ZoomedIntoAutomaton = true; renderC4Stage(); },
          }),
        ]),
      ]));
    }

    c4StageEl.appendChild(grid);
    renderC4Bar();
  }

  async function drillDownC4(child) {
    if (!child) return;
    const isAutomatonLevel = child.level === "automaton" || child.level === "state";
    if (isAutomatonLevel) {
      if (state.c4Path[state.c4Path.length - 1]?.id !== child.id) {
        state.c4Path.push({ id: child.id, level: child.level, label: humanC4Title(child) });
      }
      state.c4ZoomedIntoAutomaton = true;
      renderC4Stage();
      return;
    }

    // Call live /api/c4/navigate once per drill step; consume returned children directly.
    const cur = currentC4Node();
    try {
      const res = await fetch("/api/c4/navigate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: cur.id, direction: "down", childId: child.id, mode: "full" }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.node) {
          state.c4CurrentNode = adaptC4Node(data.node, data.children || []);
          if (Array.isArray(data.path) && data.path.length > 0) {
            state.c4Path = data.path.map((n) => ({ id: n.id, level: n.level, label: humanC4Title(n) }));
            const rootId = state.c4Root && state.c4Root.id;
            if (rootId && state.c4Path[0].id !== rootId) {
              state.c4Path.unshift({ id: rootId, level: state.c4Root.level || "context", label: "Context" });
            }
          } else if (state.c4Path[state.c4Path.length - 1]?.id !== data.node.id) {
            state.c4Path.push({ id: data.node.id, level: data.node.level, label: humanC4Title(data.node) });
          }
          state.c4SelectedChildId = null;
          state.c4ZoomedIntoAutomaton = data.node.level === "automaton" || data.node.level === "state";
          syncC4Url(data.node.id);
          renderC4Stage();
          return;
        }
      }
    } catch {}

    const adapted = adaptC4Node(child);
    state.c4CurrentNode = adapted;
    if (state.c4Path[state.c4Path.length - 1]?.id !== adapted.id) {
      state.c4Path.push({ id: adapted.id, level: adapted.level, label: humanC4Title(adapted) });
    }
    state.c4SelectedChildId = null;
    state.c4ZoomedIntoAutomaton = !Array.isArray(adapted.children) || adapted.children.length === 0;
    syncC4Url(adapted.id);
    renderC4Stage();
  }

  function layerUpC4() {
    ensureC4PathSynced();
    if (state.c4ZoomedIntoAutomaton) {
      state.c4ZoomedIntoAutomaton = false;
      const tail = state.c4Path[state.c4Path.length - 1];
      if (state.c4Path.length > 1 && tail && (tail.level === "automaton" || tail.level === "state")) {
        state.c4Path.pop();
      }
      const nextTail = state.c4Path[state.c4Path.length - 1];
      state.c4CurrentNode = (nextTail && findNodeById(state.c4Root || fallbackC4Tree(), nextTail.id)) || state.c4Root || fallbackC4Tree();
      syncC4Url(state.c4CurrentNode && state.c4CurrentNode.id);
      renderC4Stage();
      return;
    }
    if (state.c4Path.length > 1) {
      state.c4Path.pop();
      const targetId = state.c4Path[state.c4Path.length - 1].id;
      const found = findNodeById(state.c4Root || fallbackC4Tree(), targetId);
      state.c4CurrentNode = found || state.c4Root || fallbackC4Tree();
      syncC4Url(state.c4CurrentNode && state.c4CurrentNode.id);
      renderC4Stage();
    }
  }

  function layerDownC4() {
    if (state.c4ZoomedIntoAutomaton) return;
    const node = currentC4Node();
    const children = Array.isArray(node.children) ? node.children : [];
    const target = children.find((c) => c.id === state.c4SelectedChildId) || children[0];
    if (target) drillDownC4(target);
    else {
      state.c4ZoomedIntoAutomaton = true;
      renderC4Stage();
    }
  }

  function findNodeById(root, id) {
    if (!root) return null;
    if (root.id === id) return root;
    for (const ch of root.children || []) {
      const f = findNodeById(ch, id);
      if (f) return f;
    }
    return null;
  }

  function jumpC4ToIndex(idx) {
    const crumbs = ensureC4PathSynced();
    const clampedIdx = Math.max(0, Math.min(idx, crumbs.length - 1));
    const target = crumbs[clampedIdx];
    const root = state.c4Root || fallbackC4Tree();
    if (!state.c4Root) state.c4Root = root;
    if (!target || clampedIdx === 0) {
      state.c4ZoomedIntoAutomaton = false;
      state.c4CurrentNode = root;
      state.c4Path = [{ id: root.id, level: root.level || "context", label: "Context" }];
      syncC4Url(root.id);
      renderC4Stage();
      return;
    }
    state.c4Path = crumbs.slice(0, clampedIdx + 1);
    const isTargetAutomaton = target.level === "automaton" || target.level === "state";
    state.c4ZoomedIntoAutomaton = isTargetAutomaton;
    state.c4CurrentNode = findNodeById(root, target.id) || root;
    syncC4Url(state.c4CurrentNode && state.c4CurrentNode.id);
    renderC4Stage();
  }

  async function hydrateC4FromApi() {
    try {
      const [levelsRes, treeRes] = await Promise.all([
        fetch("/api/c4/levels?mode=full"),
        fetch("/api/c4/tree?mode=full"),
      ]);
      if (levelsRes.ok) {
        const lJson = await levelsRes.json();
        if (Array.isArray(lJson && lJson.levels)) state.c4Levels = lJson.levels;
      } else {
        console.warn("[hollow-shell] C4 levels fetch returned HTTP " + levelsRes.status);
      }
      if (treeRes.ok) {
        const tJson = await treeRes.json();
        if (tJson && tJson.root) {
          state.c4Root = tJson.root;
          hydrateThreadsFromC4Tree(tJson.root);
          const deepLinkId = readC4NodeIdFromUrl();
          if (deepLinkId) {
            const deepPath = findNodeWithPath(tJson.root, deepLinkId);
            if (deepPath && deepPath.length > 0) {
              const deepNode = deepPath[deepPath.length - 1];
              state.c4Path = deepPath.map((n) => ({ id: n.id, level: n.level, label: humanC4Title(n) }));
              state.c4CurrentNode = deepNode;
              state.c4ZoomedIntoAutomaton = deepNode.level === "automaton" || deepNode.level === "state";
              renderC4Bar();
              renderC4Stage();
              updateC4OwnerFrameOnCanvas();
              return;
            }
          }
          const lineage = buildPopulatedLineage(tJson.root);
          if (state.c4ZoomedIntoAutomaton) {
            state.c4Path = lineage.length > 0 ? lineage : [{ id: tJson.root.id, level: "context", label: "Context" }];
            const lastNode = findNodeById(tJson.root, state.c4Path[state.c4Path.length - 1].id);
            const autChild = lastNode && Array.isArray(lastNode.children)
              ? lastNode.children.find((ch) => ch.level === "automaton") || lastNode.children[0]
              : null;
            state.c4Path.push({
              id: autChild ? autChild.id : "c4:automaton:active",
              level: "automaton",
              label: "Automaton",
            });
            state.c4CurrentNode = lastNode || tJson.root;
            syncC4Url(autChild ? autChild.id : state.c4CurrentNode.id);
          } else if (!state.c4CurrentNode || state.c4Path.length <= 1) {
            state.c4Path = lineage.length > 0 ? lineage : [{ id: tJson.root.id, level: "context", label: "Context" }];
            const last = state.c4Path[state.c4Path.length - 1];
            state.c4CurrentNode = findNodeById(tJson.root, last.id) || tJson.root;
            syncC4Url(state.c4CurrentNode.id);
          }
          renderC4Bar();
        }
      } else {
        console.warn("[hollow-shell] C4 tree fetch returned HTTP " + treeRes.status);
      }
    } catch (err) {
      console.warn("[hollow-shell] C4 hydration failed:", err);
    }
  }

  function buildSinglePanelBar() {
    return el("div", { id: "hs-single-panel-bar", className: "hs-single-panel-bar" }, [
      el("button", {
        type: "button",
        id: "hs-single-canvas",
        className: "hs-seg-btn",
        "aria-pressed": "true",
        text: "Moore Graph",
        onClick: () => setSinglePanel("canvas"),
      }),
      el("button", {
        type: "button",
        id: "hs-single-sidepanel",
        className: "hs-seg-btn",
        "aria-pressed": "false",
        text: "Side Panel",
        onClick: () => setSinglePanel("sidepanel"),
      }),
    ]);
  }

  function mountC4Controls() {
    const toolbar = document.querySelector(".canvas-toolbar");
    const svgStage = document.getElementById("svg-stage");
    if (!toolbar || !svgStage || document.getElementById("hs-c4-bar")) return;

    c4UpBtn = el("button", {
      type: "button",
      id: "hs-c4-up",
      className: "hs-c4-btn hs-c4-nav-icon",
      "data-testid": "hs-c4-up",
      "aria-label": "Layer Up",
      title: "Zoom Up one C4 layer (Alt+ArrowUp)",
      onClick: layerUpC4,
    }, [ICONS.layerUp(), el("span", { className: "sr-only", text: "Layer Up" })]);

    c4DownBtn = el("button", {
      type: "button",
      id: "hs-c4-down",
      className: "hs-c4-btn hs-c4-nav-icon",
      "data-testid": "hs-c4-down",
      "aria-label": "Layer Down",
      title: "Drill Down one C4 layer (Alt+ArrowDown)",
      onClick: layerDownC4,
    }, [ICONS.layerDown(), el("span", { className: "sr-only", text: "Layer Down" })]);

    c4BreadcrumbsEl = el("nav", {
      className: "hs-c4-breadcrumbs",
      "aria-label": "C4 Hierarchy Breadcrumbs",
      "data-testid": "hs-c4-breadcrumbs",
    });

    // Band 2: sleek 44px OpenCode header rail — C4 | Machine Selector | 4 Transport Icons | Steppers | Author | Open Side Panel
    const machineSlot = el("div", { id: "hs-band2-machine", className: "hs-band2-group hs-band2-machine" });

    const transportGroup = el("div", {
      className: "hs-transport-group",
      role: "group",
      "aria-label": "Debugger transport controls",
      "data-testid": "hs-transport-group",
    });
    ["btn-icon-record", "btn-icon-pause", "btn-icon-debug", "btn-icon-run"].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) transportGroup.appendChild(btn);
    });

    const execGroup = el("div", { className: "hs-band2-group hs-band2-exec", "data-testid": "hs-band2-exec" });
    execGroup.appendChild(transportGroup);
    ["btn-step", "btn-step-back", "btn-freeze", "btn-reset"].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) execGroup.appendChild(btn);
    });

    const authorSlot = el("div", { id: "hs-band2-author", className: "hs-band2-group hs-band2-author" });
    const openSidePanelBtn = el("button", {
      type: "button",
      id: "hs-sidepanel-open-btn",
      className: "hs-sidepanel-open-btn",
      "data-testid": "hs-sidepanel-open-btn",
      "aria-label": "Open side panel",
      title: "Open Right Side Panel (2-Panel)",
      onClick: () => setPanels(2),
    }, [ICONS.panelTwo()]);
    const panelSwitch = buildSinglePanelBar();

    c4BarEl = el("div", { id: "hs-c4-bar", className: "hs-c4-bar hs-band2", "data-testid": "hs-c4-bar" }, [
      el("div", { className: "hs-band2-group hs-band2-c4" }, [c4UpBtn, c4DownBtn, c4BreadcrumbsEl]),
      machineSlot,
      execGroup,
      authorSlot,
      panelSwitch,
      openSidePanelBtn,
    ]);

    const canvasPanel = document.getElementById("canvas-panel") || toolbar.parentNode;
    canvasPanel.insertBefore(c4BarEl, canvasPanel.firstChild);
    rootEl.setAttribute("data-active-panel", state.activePanel);

    c4StageEl = el("div", {
      id: "hs-c4-stage",
      className: "hs-c4-stage",
      "data-testid": "hs-c4-stage",
      hidden: true,
    });
    svgStage.parentNode.insertBefore(c4StageEl, svgStage);

    // Keyboard shortcuts: Alt+ArrowUp / Alt+ArrowDown
    window.addEventListener("keydown", (ev) => {
      if (!ev.altKey) return;
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        layerUpC4();
      } else if (ev.key === "ArrowDown") {
        ev.preventDefault();
        layerDownC4();
      }
    });

    // Re-attach subtle C4 owner frame whenever app.js re-renders the SVG canvas
    const observer = new MutationObserver(() => {
      const svg = svgStage.querySelector("svg.automaton-svg");
      if (svg) updateC4OwnerFrameOnCanvas();
    });
    observer.observe(svgStage, { childList: true });

    renderC4Stage();
    renderC4Bar();
    updateC4OwnerFrameOnCanvas();
    hydrateC4FromApi();
  }

  // ---- Collapsible Right Side Panel (Secondary tools only — zero chat, zero composer) ----
  function mountSidePanelFrame() {
    const inspector = document.getElementById("inspector-panel");
    if (!inspector || document.getElementById("hs-sidepanel-head")) return;

    inspector.setAttribute("aria-label", "Moore Automata Side Panel");
    inspector.setAttribute("data-role", "side-panel");

    const head = el("div", {
      id: "hs-sidepanel-head",
      className: "hs-sidepanel-head",
      "data-testid": "hs-sidepanel-head",
    }, [
      el("div", { className: "hs-sidepanel-copy" }, [
        el("span", { className: "hs-sidepanel-title", text: "Side Panel" }),
        el("span", { className: "hs-sidepanel-sub", text: "Spec · Parity · Hooks & BP · X-Ray" }),
      ]),
      el("button", {
        type: "button",
        id: "hs-sidepanel-close",
        className: "hs-sidepanel-close",
        "data-testid": "hs-sidepanel-close",
        "aria-label": "Collapse side panel",
        title: "Collapse side panel — expand Moore Graph to full width (1-Panel)",
        onClick: () => setPanels(1),
      }, [ICONS.close()]),
    ]);

    inspector.insertBefore(head, inspector.firstChild);
  }

  async function hydrateControlIcons() {
    try {
      const res = await fetch("/api/control-icons");
      if (!res.ok) return;
      const data = await res.json();
      const recBtn = document.getElementById("btn-icon-record");
      if (recBtn && data && data.recording) {
        recBtn.setAttribute("aria-pressed", data.recording.active ? "true" : "false");
      }
      const debugBtn = document.getElementById("btn-icon-debug");
      if (debugBtn) {
        const pausedCount = Number(data && data.pausedBreaks) || 0;
        let badge = debugBtn.querySelector(".hs-paused-badge");
        if (pausedCount > 0) {
          if (!badge) {
            badge = el("span", { className: "hs-paused-badge", "data-testid": "hs-paused-badge" });
            debugBtn.appendChild(badge);
          }
          badge.textContent = String(pausedCount);
          badge.setAttribute("aria-label", `${pausedCount} paused breakpoints`);
        } else if (badge && badge.parentNode) {
          badge.parentNode.removeChild(badge);
        }
      }
    } catch {}
  }

  function bindConflictFreeShortcuts() {
    window.addEventListener("keydown", (ev) => {
      if (!ev.altKey || !ev.shiftKey) return;
      const k = ev.key.toLowerCase();
      if (k === "r") {
        ev.preventDefault();
        const btn = document.getElementById("btn-icon-record");
        if (btn) {
          btn.click();
          setTimeout(hydrateControlIcons, 180);
        }
      } else if (k === "p") {
        ev.preventDefault();
        const btn = document.getElementById("btn-icon-pause");
        if (btn) {
          btn.click();
          setTimeout(hydrateControlIcons, 180);
        }
      } else if (k === "d") {
        ev.preventDefault();
        const btn = document.getElementById("btn-icon-debug");
        if (btn) btn.click();
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        const btn = document.getElementById("btn-icon-run");
        if (btn) {
          btn.click();
          setTimeout(hydrateControlIcons, 180);
        }
      }
    });
    ["btn-icon-record", "btn-icon-pause", "btn-icon-run"].forEach((id) => {
      const elBtn = document.getElementById(id);
      if (elBtn) elBtn.addEventListener("click", () => setTimeout(hydrateControlIcons, 180));
    });
  }

  function syncResponsivePanels() {
    if (window.innerWidth < 900 && !rootEl.getAttribute("data-active-panel")) {
      rootEl.setAttribute("data-active-panel", state.activePanel);
    }
  }

  function updateScrollFades() {
    const wrap = document.getElementById("transition-table-wrap");
    if (!wrap) return;
    const scrollable = wrap.scrollWidth > wrap.clientWidth + 2;
    wrap.classList.toggle("hs-scrollable", scrollable);
    wrap.classList.toggle("hs-scroll-end", wrap.scrollLeft + wrap.clientWidth >= wrap.scrollWidth - 2);
  }

  function setupScrollFades() {
    const wrap = document.getElementById("transition-table-wrap");
    if (!wrap) return;
    wrap.addEventListener("scroll", updateScrollFades, { passive: true });
    window.addEventListener("resize", updateScrollFades);
    const observer = new MutationObserver(() => requestAnimationFrame(updateScrollFades));
    observer.observe(wrap, { childList: true, subtree: true, characterData: true });
    updateScrollFades();
  }

  function mapHarnessKind(kind) {
    var k = String(kind || "").toLowerCase();
    if (k === "google" || k === "anthropic" || k === "codex" || k === "opencode" || k === "moore") return k;
    return "moore";
  }

  async function hydrateThreadsFromGobp() {
    try {
      const res = await fetch("/api/gobp/tool", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "app_list_threads", args: { includeArchived: false } }),
      });
      if (!res.ok) {
        console.warn("[hollow-shell] GOBP thread hydration returned HTTP " + res.status);
        return;
      }
      const payload = await res.json();
      const threads =
        payload && payload.structuredContent && Array.isArray(payload.structuredContent.threads)
          ? payload.structuredContent.threads
          : [];
      if (!threads.length) return;
      state.threads = threads.map((thread) => {
        const members = Array.isArray(thread.members)
          ? thread.members
          : Array.isArray(thread.sessions)
            ? thread.sessions
            : [];
        return {
          id: thread.id,
          name: thread.title || thread.name || thread.id,
          linkedProjects:
            Array.isArray(thread.linkedProjects) && thread.linkedProjects.length
              ? thread.linkedProjects
              : ["linked_projects"],
          sessions: members.map((member) => {
            const sid = member.sessionId || member.id || "ses-unknown";
            const live = member.liveStatus === "running" ? "running" : member.exists === false ? "paused" : "idle";
            return {
              id: sid,
              title: member.alias || member.title || member.role || sid,
              harness: mapHarnessKind(member.harnessKind || thread.harnessKind),
              depth: 0,
              isOrchestrator: true,
              status: live,
              preview: member.role || member.typeName || `Depth-0 Orchestrator Session · ${live}`,
              expanded: false,
              subagents: [],
            };
          }),
        };
      });
      if (!state.threads.some((t) => t.id === state.activeThreadId)) {
        state.activeThreadId = state.threads[0].id;
      }
      renderThreadsTabs();
      updateC4OwnerFrameOnCanvas();
    } catch (e) {
      console.warn("[hollow-shell] GOBP thread hydration failed:", e);
    }
  }

  function normalizeDebugPanel() {
    const debugPanel = document.getElementById("panel-debug");
    if (!debugPanel) return;

    const cmdSelect = debugPanel.querySelector('select[aria-label="Hook command"]');
    if (cmdSelect && cmdSelect.dataset.hsHookPatched !== "1") {
      cmdSelect.dataset.hsHookPatched = "1";
      const prevIdx = cmdSelect.selectedIndex;
      for (const opt of Array.from(cmdSelect.options)) {
        if (opt.value.startsWith("bun packages/debugger/debugger-service/hooks/")) {
          const aligned = opt.value.replace(/^bun packages\/debugger\//, "bun ");
          opt.value = aligned;
          opt.textContent = aligned;
        }
      }
      if (prevIdx >= 0 && prevIdx < cmdSelect.options.length) cmdSelect.selectedIndex = prevIdx;
    }

    for (const btn of Array.from(debugPanel.querySelectorAll("button"))) {
      if ((btn.textContent || "").trim() !== "Run Hook Dry-Run" || btn.dataset.hsDryRunPatched === "1") continue;
      btn.dataset.hsDryRunPatched = "1";
      btn.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const card = btn.closest(".subcard") || debugPanel;
        const cSel = card.querySelector('select[aria-label="Hook command"]');
        const eSel = card.querySelector('select[aria-label="Hook event"]');
        const pSel = card.querySelector('select[aria-label="Hook payload JSON"]');
        for (const stale of Array.from(card.querySelectorAll('[data-testid="hs-hook-dry-run-error"], [data-testid="hs-hook-dry-run-result"], pre.code-block'))) {
          if (stale.parentNode) stale.parentNode.removeChild(stale);
        }
        const showInlineErr = (msg) => {
          const box = el("div", {
            className: "hs-inline-error",
            role: "alert",
            "data-testid": "hs-hook-dry-run-error",
            text: msg,
          });
          card.appendChild(box);
          showToast(msg, true);
        };
        let payload = {};
        try {
          payload = JSON.parse((pSel && pSel.value) || "{}");
        } catch {
          showInlineErr("Invalid enumerated hook payload JSON");
          return;
        }
        const command = cSel ? cSel.value : "";
        const event = eSel ? eSel.value : "Stop";
        btn.disabled = true;
        try {
          const res = await fetch("/api/hooks/dry-run", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              command,
              event,
              payload,
              env: { DEBUGGER_BASE_URL: window.location.origin },
            }),
          });
          const rawText = await res.text();
          let data = null;
          try { data = rawText ? JSON.parse(rawText) : null; } catch {}
          if (!res.ok || (data && data.ok === false)) {
            const detail = (data && data.error) || rawText || `HTTP ${res.status}`;
            showInlineErr(`Hook dry-run failed (HTTP ${res.status}): ${detail}`);
            return;
          }
          card.appendChild(el("pre", {
            className: "code-block",
            "data-testid": "hs-hook-dry-run-result",
            text: JSON.stringify(data || {}, null, 2),
          }));
          showToast("Hook dry-run complete");
        } catch (err) {
          showInlineErr(`Hook dry-run error: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          btn.disabled = false;
        }
      }, true);
    }
  }

  function mountDebugPanelEnhancements() {
    const debugPanel = document.getElementById("panel-debug");
    if (!debugPanel) return;
    new MutationObserver(normalizeDebugPanel).observe(debugPanel, { childList: true, subtree: true });
    normalizeDebugPanel();
  }

  function mountCmdkEnhancements() {
    const dlg = document.getElementById("cmdk-dialog");
    const search = document.getElementById("cmdk-search");
    const list = document.getElementById("cmdk-list");
    if (!dlg || !search || !list) return;

    // Avoid Chromium's native type="search" Escape hijack that clears text instead of closing dialog
    if (search.getAttribute("type") === "search") search.setAttribute("type", "text");

    let lastOpener = null;
    const captureOpener = (candidate, trusted) => {
      if (!dlg.open && candidate instanceof HTMLElement && (trusted || !lastOpener)) lastOpener = candidate;
    };
    document.addEventListener("click", (ev) => {
      if (ev.target instanceof Element && ev.target.closest("button.cmdk-item")) {
        lastOpener = null;
        return;
      }
      const target = ev.target instanceof Element ? ev.target.closest("#btn-cmdk, #hs-nav-search") : null;
      if (target) captureOpener(target, Boolean(ev.isTrusted));
    }, true);
    document.addEventListener("keydown", (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") captureOpener(document.activeElement, true);
    }, true);

    const handleEsc = (ev) => {
      if (ev.key !== "Escape") return;
      if (!dlg.open) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      dlg.close();
    };
    search.addEventListener("keydown", handleEsc, true);
    dlg.addEventListener("keydown", handleEsc, true);

    dlg.addEventListener("close", () => {
      const target = lastOpener;
      lastOpener = null;
      if (target && target.isConnected && typeof target.focus === "function") {
        setTimeout(() => {
          const active = document.activeElement;
          const focusFree = !active || active === document.body || active === document.documentElement || active === target || dlg.contains(active);
          if (focusFree && target.isConnected && !dlg.open) target.focus();
        }, 0);
      }
    });

    const syncEmptyState = () => {
      const hasItems = Boolean(list.querySelector("button.cmdk-item"));
      const existing = list.querySelector('[data-testid="hs-cmdk-empty"]');
      if (!hasItems && !existing) {
        list.appendChild(el("div", {
          className: "hs-cmdk-empty",
          "data-testid": "hs-cmdk-empty",
          role: "status",
          text: "No matching states, commands, or machines",
        }));
      } else if (hasItems && existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
      }
    };
    new MutationObserver(syncEmptyState).observe(list, { childList: true });
    search.addEventListener("input", () => setTimeout(syncEmptyState, 0));
    syncEmptyState();
  }

  function mountCanvasOverlayChrome() {
    const canvasPanel = document.getElementById("canvas-panel");
    const toastRegion = document.getElementById("toast-region");
    if (canvasPanel && toastRegion && toastRegion.parentNode !== canvasPanel) {
      canvasPanel.appendChild(toastRegion);
    }
    const livenessBadge = document.getElementById("liveness-badge");
    if (livenessBadge) livenessBadge.setAttribute("aria-live", "polite");
  }

  function setInboxTabActive(active) {
    inboxTabActive = Boolean(active);
    if (inboxTabBtnEl) {
      inboxTabBtnEl.setAttribute("aria-selected", inboxTabActive ? "true" : "false");
      inboxTabBtnEl.tabIndex = inboxTabActive ? 0 : -1;
    }
    if (inboxPanelEl) inboxPanelEl.hidden = !inboxTabActive;
    if (inboxTabActive) {
      state.buildTabActive = false;
      if (buildTabBtnEl) {
        buildTabBtnEl.setAttribute("aria-selected", "false");
        buildTabBtnEl.tabIndex = -1;
      }
      if (buildPanelEl) buildPanelEl.hidden = true;
      for (const tid of LEGACY_TABS) {
        const tb = document.getElementById("tab-" + tid);
        const tp = document.getElementById("panel-" + tid);
        if (tb) {
          tb.setAttribute("aria-selected", "false");
          tb.tabIndex = -1;
        }
        if (tp) tp.hidden = true;
      }
      loadMailbox(mailboxView);
    }
    syncAuthorToggleAria();
  }

  function setMailboxFeedback(message, isError) {
    if (!mailboxFeedbackEl) return;
    mailboxFeedbackEl.textContent = message || "";
    mailboxFeedbackEl.className = "hs-mailbox-feedback" + (isError ? " is-error" : "");
  }

  function updateInboxBadge(count) {
    if (!inboxBadgeEl) return;
    inboxBadgeEl.textContent = String(count);
    inboxBadgeEl.hidden = count <= 0;
  }

  async function loadMailbox(view) {
    mailboxView = view === "outbox" ? "outbox" : "inbox";
    if (mailboxInboxBtn) mailboxInboxBtn.classList.toggle("is-active", mailboxView === "inbox");
    if (mailboxOutboxBtn) mailboxOutboxBtn.classList.toggle("is-active", mailboxView === "outbox");
    try {
      const res = await fetch("/api/mailbox/" + mailboxView + "?limit=100", { headers: { accept: "application/json" } });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error((data && data.error) || "HTTP " + res.status);
      mailboxMessages = Array.isArray(data.messages) ? data.messages : [];
      updateInboxBadge(typeof data.unread === "number" ? data.unread : 0);
      setMailboxFeedback("", false);
    } catch (err) {
      mailboxMessages = [];
      setMailboxFeedback("Mailbox unavailable: " + (err instanceof Error ? err.message : String(err)), true);
    }
    renderMailboxList();
  }

  async function mailboxPost(path, payload) {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || "HTTP " + res.status);
    }
    return data;
  }

  function renderMailboxList() {
    if (!mailboxListEl) return;
    mailboxListEl.replaceChildren();
    if (!mailboxMessages.length) {
      mailboxListEl.appendChild(el("div", {
        className: "hs-mailbox-empty",
        "data-testid": "hs-mailbox-empty",
        text: mailboxView === "inbox" ? "Inbox is empty." : "Outbox is empty.",
      }));
      return;
    }
    for (const msg of mailboxMessages) {
      const fromLabel = (msg.from && (msg.from.harness + "/" + msg.from.actor)) || "unknown";
      const to = msg.to || {};
      const toParts = [to.harness, to.actor, to.channel].filter(Boolean);
      const toLabel = toParts.length ? toParts.join("/") : "broadcast";
      const item = el("article", {
        className: "hs-mailbox-item",
        "data-testid": "hs-mailbox-item-" + msg.id,
        "data-message-id": msg.id,
      }, [
        el("div", { className: "hs-mailbox-item-head" }, [
          el("span", { className: "hs-mailbox-topic", text: msg.topic || "(no topic)" }),
          el("span", { className: "hs-mailbox-pills" }, [
            el("span", { className: "hs-mailbox-pill hs-mailbox-kind", text: msg.kind || "task" }),
            el("span", { className: "hs-mailbox-pill hs-mailbox-status is-" + (msg.status || "queued"), text: msg.status || "queued" }),
          ]),
        ]),
        el("div", { className: "hs-mailbox-meta", text: fromLabel + " → " + toLabel + " · " + (msg.created_at || "") }),
        msg.body ? el("div", { className: "hs-mailbox-body", text: msg.body }) : null,
      ]);
      if (mailboxView === "inbox" && (msg.status === "queued" || msg.status === "claimed")) {
        const actions = el("div", { className: "hs-mailbox-item-actions" });
        if (msg.status === "queued") {
          actions.appendChild(el("button", {
            type: "button",
            className: "btn btn-sm hs-mailbox-action",
            "data-testid": "hs-mailbox-claim-" + msg.id,
            text: "Claim",
            onClick: () => runMailboxAction("claim", msg.id),
          }));
        }
        actions.appendChild(el("button", {
          type: "button",
          className: "btn btn-sm hs-mailbox-action",
          "data-testid": "hs-mailbox-ack-" + msg.id,
          text: "Ack",
          onClick: () => runMailboxAction("ack", msg.id),
        }));
        actions.appendChild(el("button", {
          type: "button",
          className: "btn btn-sm hs-mailbox-action",
          "data-testid": "hs-mailbox-fail-" + msg.id,
          text: "Fail",
          onClick: () => runMailboxAction("fail", msg.id),
        }));
        item.appendChild(actions);
      }
      mailboxListEl.appendChild(item);
    }
  }

  async function runMailboxAction(action, id) {
    try {
      const payload = action === "fail" ? { id, reason: "failed from MooreFSM inbox" } : { id };
      await mailboxPost("/api/mailbox/" + action, payload);
      setMailboxFeedback(action === "ack" ? "Message acknowledged." : action === "claim" ? "Message claimed." : "Message moved to deadletter.", false);
      await loadMailbox("inbox");
    } catch (err) {
      setMailboxFeedback("Action failed: " + (err instanceof Error ? err.message : String(err)), true);
    }
  }

  async function sendMailboxMessage() {
    if (!mailboxTopicEl || !mailboxBodyEl) return;
    const topic = (mailboxTopicEl.value || "").trim();
    const body = (mailboxBodyEl.value || "").trim();
    if (!topic && !body) {
      setMailboxFeedback("Add a topic or body before sending.", true);
      return;
    }
    const to = {};
    const harness = (mailboxToHarnessEl.value || "").trim();
    const actor = (mailboxToActorEl.value || "").trim();
    const channel = (mailboxChannelEl.value || "").trim();
    if (harness) to.harness = harness;
    if (actor) to.actor = actor;
    if (channel) to.channel = channel;
    try {
      await mailboxPost("/api/mailbox/send", {
        from: { harness: "moorefsm", actor: "debugger" },
        to,
        kind: mailboxKindEl.value || "task",
        topic,
        body,
      });
      mailboxTopicEl.value = "";
      mailboxBodyEl.value = "";
      setMailboxFeedback("Message queued in outbox and inbox.", false);
      await loadMailbox("outbox");
    } catch (err) {
      setMailboxFeedback("Send failed: " + (err instanceof Error ? err.message : String(err)), true);
    }
  }

  function mountMailboxTabInSidePanel() {
    const inspector = document.getElementById("inspector-panel");
    if (!inspector || document.getElementById("tab-inbox")) return;
    const tablist = inspector.querySelector(".tablist");
    const tabBody = inspector.querySelector(".tab-body");
    if (!tablist || !tabBody) return;

    inboxBadgeEl = el("span", { className: "hs-mailbox-badge", "data-testid": "hs-inbox-badge", text: "0", hidden: true });
    inboxTabBtnEl = el("button", {
      type: "button",
      className: "tab-btn",
      role: "tab",
      id: "tab-inbox",
      "data-testid": "tab-inbox",
      "aria-selected": "false",
      "aria-controls": "panel-inbox",
      tabIndex: -1,
      onClick: () => setInboxTabActive(true),
      onKeydown: (ev) => {
        if (ev.key === "ArrowLeft") {
          ev.preventDefault();
          const prev = document.getElementById("tab-xray");
          if (prev) {
            setInboxTabActive(false);
            prev.click();
            prev.focus();
          }
        } else if (ev.key === "ArrowRight") {
          ev.preventDefault();
          setInboxTabActive(false);
          setBuildTabActive(true);
          if (buildTabBtnEl) buildTabBtnEl.focus();
        }
      },
    }, [el("span", { text: "Inbox" }), inboxBadgeEl]);
    tablist.appendChild(inboxTabBtnEl);

    for (const tid of [...LEGACY_TABS, "build"]) {
      const tb = document.getElementById("tab-" + tid);
      if (tb) tb.addEventListener("click", () => setInboxTabActive(false));
    }

    mailboxInboxBtn = el("button", {
      type: "button",
      className: "hs-mailbox-view-btn is-active",
      "data-testid": "hs-mailbox-view-inbox",
      text: "Inbox",
      onClick: () => loadMailbox("inbox"),
    });
    mailboxOutboxBtn = el("button", {
      type: "button",
      className: "hs-mailbox-view-btn",
      "data-testid": "hs-mailbox-view-outbox",
      text: "Outbox",
      onClick: () => loadMailbox("outbox"),
    });
    const refreshBtn = el("button", {
      type: "button",
      className: "btn btn-sm",
      "data-testid": "hs-mailbox-refresh",
      text: "Refresh",
      onClick: () => loadMailbox(mailboxView),
    });

    mailboxKindEl = el("select", { id: "hs-mailbox-kind", "data-testid": "hs-mailbox-kind", "aria-label": "Message kind" });
    for (const kind of ["task", "event", "reply", "handoff", "alert"]) {
      mailboxKindEl.appendChild(el("option", { value: kind, text: kind }));
    }
    mailboxToHarnessEl = el("input", { id: "hs-mailbox-to-harness", "data-testid": "hs-mailbox-to-harness", type: "text", placeholder: "To harness (e.g. turing, *)", "aria-label": "To harness" });
    mailboxToActorEl = el("input", { id: "hs-mailbox-to-actor", "data-testid": "hs-mailbox-to-actor", type: "text", placeholder: "To actor (optional)", "aria-label": "To actor" });
    mailboxChannelEl = el("input", { id: "hs-mailbox-channel", "data-testid": "hs-mailbox-channel", type: "text", placeholder: "Channel (optional)", "aria-label": "Channel" });
    mailboxTopicEl = el("input", { id: "hs-mailbox-topic", "data-testid": "hs-mailbox-topic", className: "hs-mailbox-topic", type: "text", placeholder: "Topic", "aria-label": "Topic" });
    mailboxBodyEl = el("textarea", { id: "hs-mailbox-body", "data-testid": "hs-mailbox-body", rows: "2", placeholder: "Message body (secrets are redacted before persist)", "aria-label": "Message body" });
    mailboxFeedbackEl = el("div", { id: "hs-mailbox-feedback", "data-testid": "hs-mailbox-feedback", className: "hs-mailbox-feedback", role: "status", "aria-live": "polite" });
    mailboxListEl = el("div", { id: "hs-mailbox-list", "data-testid": "hs-mailbox-list", className: "hs-mailbox-list" });

    const form = el("form", {
      className: "hs-mailbox-form",
      "data-testid": "hs-mailbox-form",
      onSubmit: (ev) => {
        ev.preventDefault();
        sendMailboxMessage();
      },
    }, [
      el("div", { className: "hs-mailbox-form-row" }, [mailboxKindEl, mailboxToHarnessEl, mailboxToActorEl, mailboxChannelEl]),
      mailboxTopicEl,
      mailboxBodyEl,
      el("div", { className: "hs-mailbox-actions" }, [
        el("button", { type: "submit", className: "btn btn-sm btn-primary", id: "hs-mailbox-send", "data-testid": "hs-mailbox-send", text: "Send" }),
      ]),
    ]);

    inboxPanelEl = el("div", {
      className: "tabpanel hs-mailbox-panel",
      role: "tabpanel",
      id: "panel-inbox",
      "data-testid": "panel-inbox",
      "aria-labelledby": "tab-inbox",
      hidden: true,
    }, [
      el("div", { className: "hs-mailbox-head" }, [
        el("h2", { className: "hs-mailbox-title", text: "Inbox / Outbox" }),
        el("div", { className: "hs-mailbox-head-actions" }, [mailboxInboxBtn, mailboxOutboxBtn, refreshBtn]),
      ]),
      el("div", { className: "hs-mailbox-hint", text: "Session- and tool-agnostic mailbox_v1 · shared ~/.langmatter/mailbox" }),
      form,
      mailboxFeedbackEl,
      mailboxListEl,
    ]);
    tabBody.appendChild(inboxPanelEl);

    loadMailbox("inbox");
  }

  function applyLockedBrandNaming() {
    const brandTitle = document.querySelector(".brand-title");
    if (brandTitle) brandTitle.textContent = "MooreFSM";
    const brandSubtitle = document.querySelector(".brand-subtitle");
    if (brandSubtitle) brandSubtitle.textContent = "LangMatter · State-Machine IDE";
    document.title = "MooreFSM — LangMatter State-Machine IDE";
  }

  function init() {
    mountTopStrip();
    mountSidePanelFrame();
    mountC4Controls();
    mountBuildTabInSidePanel();
    mountMailboxTabInSidePanel();
    applyLockedBrandNaming();
    mountDebugPanelEnhancements();
    mountCmdkEnhancements();
    mountCanvasOverlayChrome();
    bindConflictFreeShortcuts();
    syncResponsivePanels();
    setupScrollFades();
    window.addEventListener("resize", () => {
      syncResponsivePanels();
      scrollC4BreadcrumbsToEnd();
    });
    syncSimpleMode(false);
    syncQuals();
    hydrateControlIcons();
    hydrateThreadsFromGobp();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
