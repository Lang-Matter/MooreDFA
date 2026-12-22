(function () {
  "use strict";

  const MOORE_B_PRESET = {
    id: "moore-machine-b",
    name: "Moore Machine B (1956 Classic)",
    omcSubsystem: "classic-automaton",
    description: "Edward F. Moore's classic 4-state sequential machine (q1..q4) with transition & output tables.",
    naturalLanguage: [
      "Start at Q4.",
      "Output of Q1 is 0.",
      "Output of Q2 is 1.",
      "Output of Q3 is 0.",
      "Output of Q4 is 0.",
      "Q4 -> Q2 on 0.",
      "Q4 -> Q2 on 1.",
      "Q1 -> Q2 on 0.",
      "Q1 -> Q3 on 1.",
      "Q2 -> Q1 on 0.",
      "Q2 -> Q3 on 1.",
      "Q3 -> Q1 on 0.",
      "Q3 -> Q2 on 1.",
      "Accept at Q2.",
    ].join("\n"),
  };

  function allPresetsList() {
    const catalogPresets = (state.omcCatalog && Array.isArray(state.omcCatalog.presets)) ? state.omcCatalog.presets : [];
    const hasMooreB = catalogPresets.some((p) => p && p.id === MOORE_B_PRESET.id);
    return hasMooreB ? catalogPresets : [MOORE_B_PRESET, ...catalogPresets];
  }

  const STRICT_LOOPBACK_ORIGIN_RE =
    /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i;

  function normalizeLoopbackOrigin(raw) {
    if (typeof raw !== "string" || !raw) return null;
    const match = STRICT_LOOPBACK_ORIGIN_RE.exec(raw);
    if (!match) return null;
    if (match[3] !== undefined) {
      const portNum = Number(match[3]);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      if (parsed.username || parsed.password) return null;
      if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
      return parsed.origin;
    } catch {
      return null;
    }
  }

  function isLoopbackOrigin(raw) {
    return normalizeLoopbackOrigin(raw) !== null;
  }

  const PARENT_SYNC_TRIGGERS = new Set([
    "omf:moore:hello",
    "omf:moore:sync-request",
    "omf:moore:request-sync",
    "omf:theme",
  ]);
  let verifiedParentOrigin = null;

  const state = {
    automaton: null, frames: [], selectedState: null, connectMode: false,
    lastCausalCutSeq: 0, lastOrigin: "ui",
    canvasStyle: (function () { try { return localStorage.getItem("dbg-canvas-style") || "hatch"; } catch { return "hatch"; } })(),
    activeTab: "spec", manifest: null, omcCatalog: null, omcFilter: "",
    breakpoints: [], spans: [], claudeSessions: null,
    hookDryRunResult: null, effectResult: null, portResult: null,
    harnesses: null, hookAudit: null, xrayResult: null, diffResult: null, handoffs: [],
    options: null, selectedMachineKind: "moore",
    automata: [], zoom: { scale: 1, tx: 0, ty: 0 },
    controllers: new Map(),
  };

  const $ = (id) => document.getElementById(id);
  const clear = (node) => { while (node && node.firstChild) node.removeChild(node.firstChild); };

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
        if (ch !== null && ch !== undefined && ch !== false) node.appendChild(typeof ch === "string" ? document.createTextNode(ch) : ch);
      }
    } else if (typeof children === "string") node.appendChild(document.createTextNode(children));
    else if (children instanceof Node) node.appendChild(children);
    return node;
  }

  const kpi = (val, lbl) => el("div", { className: "kpi-box" }, [el("div", { className: "kpi-val", text: String(val) }), el("div", { className: "kpi-lbl", text: lbl })]);
  const card = (title, right, body, extra) => el("div", { className: "subcard", ...(extra || {}) }, [
    right ? el("div", { className: "subcard-head" }, [el("h3", { className: "subcard-title", text: title }), right]) : el("h3", { className: "subcard-title", text: title }),
    ...(Array.isArray(body) ? body : [body]),
  ]);

  function toast(msg, isErr) {
    const region = $("toast-region");
    if (!region) return;
    const item = el("div", { className: "toast" + (isErr ? " is-err" : ""), text: msg });
    region.appendChild(item);
    setTimeout(() => { if (item.parentNode) item.parentNode.removeChild(item); }, 3200);
  }

  async function copyText(str, label) {
    try { await navigator.clipboard.writeText(str); toast("Copied " + label); }
    catch { toast("Clipboard unavailable — copy from code block", true); }
  }

  async function apiFetch(channel, url, opts) {
    const prev = state.controllers.get(channel);
    if (prev) prev.abort();
    const ctrl = new AbortController();
    state.controllers.set(channel, ctrl);
    try {
      const res = await fetch(url, { ...(opts || {}), signal: ctrl.signal });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error(data.error || "HTTP " + res.status);
      if (data && typeof data === "object" && !Array.isArray(data) && typeof data.causalCutSeq !== "number") {
        const rawSeq = res.headers.get("x-causal-cut-seq");
        if (rawSeq !== null && rawSeq.trim() !== "") {
          const hdrSeq = Number(rawSeq.trim());
          if (Number.isFinite(hdrSeq) && hdrSeq >= 0) data.causalCutSeq = hdrSeq;
        }
      }
      return data;
    } catch (err) {
      if (err && err.name === "AbortError") return null;
      toast(err instanceof Error ? err.message : String(err), true);
      throw err;
    } finally {
      if (state.controllers.get(channel) === ctrl) state.controllers.delete(channel);
    }
  }

  const postJson = (ch, url, body) => apiFetch(ch, url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  function resolveLoopbackParentOrigin() {
    // 1. Handshake-verified loopback parent origin
    const verified = normalizeLoopbackOrigin(verifiedParentOrigin);
    if (verified) return verified;

    // 2. Browser ancestorOrigins (fail closed if non-loopback)
    try {
      const ancestors = window.location && window.location.ancestorOrigins;
      if (ancestors && ancestors.length > 0 && ancestors[0]) {
        return normalizeLoopbackOrigin(ancestors[0]);
      }
    } catch {
      return null;
    }

    // 3. Explicit ?parentOrigin= query param (fail closed on non-loopback, trailing slash, credentials, or extra path/query/hash)
    try {
      const qp = new URLSearchParams(window.location.search).get("parentOrigin");
      if (qp) {
        return normalizeLoopbackOrigin(qp);
      }
    } catch {
      return null;
    }

    // 4. document.referrer origin (fail closed if non-loopback)
    try {
      if (document.referrer) {
        const refOrigin = new URL(document.referrer).origin;
        return normalizeLoopbackOrigin(refOrigin);
      }
    } catch {
      return null;
    }

    // 5. Host-matched loopback fallback (never "*" or non-loopback)
    const host = window.location && window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return `http://${host}:4132`;
    }
    if (host === "[::1]" || host === "::1") {
      return "http://[::1]:4132";
    }
    return null;
  }

  function emitParentStateSync(aut, originOverride) {
    if (!aut || window.parent === window) return;
    if (document.documentElement.dataset.embed !== "canvas-stage") return;
    const targetOrigin = resolveLoopbackParentOrigin();
    if (!targetOrigin) return;
    const emittedOrigin =
      typeof originOverride === "string" && originOverride ? originOverride : state.lastOrigin || "ui";
    try {
      window.parent.postMessage(
        {
          type: "omf:moore:state",
          version: 1,
          causalCutSeq: state.lastCausalCutSeq ?? 0,
          origin: emittedOrigin,
          automaton: aut,
          frames: state.frames,
        },
        targetOrigin,
      );
    } catch {}
    if (emittedOrigin !== "ui") {
      state.lastOrigin = "ui";
    }
  }

  function bindParentOriginHandshake() {
    if (window.parent === window) return;
    if (document.documentElement.dataset.embed !== "canvas-stage") return;
    window.addEventListener("message", (ev) => {
      if (!ev || ev.source !== window.parent) return;
      const senderOrigin = normalizeLoopbackOrigin(ev.origin);
      if (!senderOrigin) return;
      const payload = ev.data;
      if (
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload) ||
        !Object.prototype.hasOwnProperty.call(payload, "type") ||
        typeof payload.type !== "string" ||
        !PARENT_SYNC_TRIGGERS.has(payload.type)
      ) {
        return;
      }
      verifiedParentOrigin = senderOrigin;
      if (state.automaton) {
        emitParentStateSync(state.automaton, "ui");
      }
    });
    const targetOrigin = resolveLoopbackParentOrigin();
    if (targetOrigin) {
      try {
        window.parent.postMessage(
          {
            type: "omf:moore:ready",
            version: 1,
            embed: "canvas-stage",
            causalCutSeq: state.lastCausalCutSeq ?? 0,
          },
          targetOrigin,
        );
      } catch {}
    }
  }

  // ---- Core Automaton Sync ----
  function applyAutomaton(aut, frames, causalCutSeq) {
    if (!aut) return;
    if (typeof causalCutSeq === "number" && Number.isFinite(causalCutSeq) && causalCutSeq >= 0) {
      if (causalCutSeq < (state.lastCausalCutSeq ?? 0)) return;
      state.lastCausalCutSeq = causalCutSeq;
    }
    const prevAutomatonId = state.automaton ? state.automaton.automatonId : null;
    state.automaton = aut;
    state.frames = Array.isArray(frames) ? frames : [];
    if (prevAutomatonId !== aut.automatonId) state.zoom = { scale: 1, tx: 0, ty: 0 };
    if (!state.selectedState || !aut.states.some((s) => s.id === state.selectedState)) state.selectedState = aut.currentState;
    syncStructuredFromAutomaton(aut);
    renderTopbar();
    renderCanvas();
    renderStepperDock();
    renderMooreTablesFull();
    renderPresetChips();
    if (state.activeTab === "spec") renderSpecTab();
    emitParentStateSync(aut);
  }

  async function loadAutomatonList() {
    const data = await apiFetch("aut-list", "/api/automaton/list");
    if (data && Array.isArray(data.automatons)) state.automatons = data.automatons;
    if (data && data.active) applyAutomaton(data.active, data.frames, data.causalCutSeq);
    else renderStructuredControls();
  }

  async function loadAutomatonById(automatonId) {
    if (!automatonId) return null;
    const data = await apiFetch("aut-select", "/api/automaton/list?automatonId=" + encodeURIComponent(automatonId));
    if (data && data.active) {
      state.lastOrigin = typeof data.origin === "string" && data.origin ? data.origin : "ui";
      state.selectedState = data.active.currentState;
      applyAutomaton(data.active, data.frames, data.causalCutSeq);
      toast("Switched automaton: " + data.active.name);
    }
    return data;
  }

  function optionChoices(key) {
    const opts = state.options;
    return opts && Array.isArray(opts[key]) ? opts[key] : [];
  }

  function fillSelect(select, choices, preferred, placeholder) {
    if (!select) return;
    const prev = preferred !== undefined ? preferred : select.value;
    clear(select);
    if (placeholder) select.appendChild(el("option", { value: "", text: placeholder }));
    for (const choice of choices) {
      const value = typeof choice === "string" ? choice : choice.value;
      const label = typeof choice === "string" ? choice : (choice.label || choice.value);
      select.appendChild(el("option", { value, text: label }));
    }
    if (prev !== undefined && prev !== null && [...select.options].some((o) => o.value === prev)) select.value = prev;
    else if (select.options.length > 0) select.selectedIndex = 0;
  }

  function machineKindLabel(kind) {
    const choice = optionChoices("machineKinds").find((c) => c.value === kind);
    return choice ? choice.label : (kind || "moore");
  }

  async function loadMooreOptions() {
    try {
      const data = await apiFetch("moore-options", "/api/moore/options");
      if (data && data.options) {
        state.options = data.options;
        renderStructuredControls();
      }
    } catch {}
  }

  function definitionFromAutomaton(aut, machineKind) {
    const kind = machineKind || state.selectedMachineKind || "moore";
    if (!aut) {
      const fallbackName = (optionChoices("automatonNameCandidates")[0] || {}).value || "Structured Moore Machine";
      return { name: fallbackName, machineKind: kind, states: [], transitions: [] };
    }
    return {
      name: aut.name,
      machineKind: kind,
      ...(aut.initialState ? { initialState: aut.initialState } : {}),
      states: (aut.states || []).map((s) => ({
        id: s.id, kind: s.kind, output: s.output, label: s.label, description: s.description,
        breakpointTools: Array.isArray(s.breakpointTools) ? s.breakpointTools : [],
      })),
      transitions: (aut.transitions || []).map((t) => ({
        from: t.from, to: t.to, event: t.event,
        ...(t.guard ? { guard: t.guard } : {}),
        ...(t.action ? { action: t.action } : {}),
        ...(t.breakpoint ? { breakpoint: true } : {}),
      })),
    };
  }

  function renderStructuredControls() {
    const opts = state.options;
    if (!opts) return;
    const aut = state.automaton;
    const automatonChoices = (state.automatons || []).map((a) => ({ value: a.name, label: a.name }));
    const knownNames = new Set(automatonChoices.map((c) => c.value));
    for (const choice of optionChoices("automatonNameCandidates")) {
      const value = typeof choice === "string" ? choice : choice.value;
      if (!knownNames.has(value)) {
        automatonChoices.push(typeof choice === "string" ? { value, label: value } : choice);
        knownNames.add(value);
      }
    }
    fillSelect($("automaton-name"), automatonChoices, aut ? aut.name : undefined);
    fillSelect($("struct-machine-kind"), optionChoices("machineKinds"), state.selectedMachineKind || "moore");
    const existingIds = new Set(aut ? aut.states.map((s) => s.id) : []);
    fillSelect($("struct-state"), optionChoices("stateNameCandidates").filter((c) => !existingIds.has(c.value)));
    const kindSel = $("struct-kind");
    fillSelect(kindSel, optionChoices("stateKinds"), kindSel && kindSel.options.length > 0 ? undefined : "normal");
    const outputSel = $("struct-output");
    fillSelect(outputSel, optionChoices("outputs"), outputSel && outputSel.options.length > 0 ? undefined : "0");
    const stateIds = aut ? aut.states.map((s) => s.id) : [];
    const fromSel = $("struct-from");
    fillSelect(fromSel, stateIds, fromSel && fromSel.options.length > 0 && stateIds.includes(fromSel.value) ? undefined : (aut ? aut.currentState : undefined));
    const toSel = $("struct-to");
    fillSelect(toSel, stateIds, toSel && toSel.options.length > 0 && stateIds.includes(toSel.value) ? undefined : (aut ? aut.currentState : undefined));
    const eventSel = $("struct-event");
    fillSelect(eventSel, optionChoices("events"), eventSel && eventSel.options.length > 0 ? undefined : "next");
    const guardSel = $("struct-guard");
    fillSelect(guardSel, optionChoices("guards"), guardSel && guardSel.options.length > 0 ? undefined : "", "No guard");
    const summary = $("structured-summary");
    if (summary) {
      summary.textContent = aut
        ? `Structured ${machineKindLabel(state.selectedMachineKind || "moore")} · ${aut.states.length} states · ${aut.transitions.length} transitions — enumerated controls only.`
        : "Choose enumerated states, outputs, events and guards.";
    }
  }

  function syncStructuredFromAutomaton(aut) {
    const nameSel = $("automaton-name");
    if (nameSel && aut && aut.name && [...nameSel.options].some((o) => o.value === aut.name)) nameSel.value = aut.name;
    renderStructuredControls();
  }

  async function compileDefinition(definition) {
    const data = await postJson("aut-compile", "/api/automaton/compile-definition", definition);
    if (data && data.automaton) {
      state.lastOrigin = typeof data.origin === "string" && data.origin ? data.origin : "ui";
      state.selectedState = data.automaton.currentState;
      applyAutomaton(data.automaton, data.frames || [], data.causalCutSeq);
      toast("Compiled structured: " + data.automaton.name);
      loadManifest();
      loadBreakpoints();
      loadMooreOptions();
    }
    return data;
  }

  async function compileCurrent(nameOv, nlOv) {
    if (nameOv === undefined && nlOv === undefined) {
      const aut = state.automaton;
      if (!aut) return toast("Load a preset or pick a machine first", true);
      const nameSel = $("automaton-name");
      if (nameSel && nameSel.value) {
        const listed = (state.automatons || []).find((a) => a.name === nameSel.value);
        if (listed && (!state.automaton || listed.automatonId !== state.automaton.automatonId)) {
          return loadAutomatonById(listed.automatonId);
        }
      }
      const definition = definitionFromAutomaton(aut, $("struct-machine-kind") ? $("struct-machine-kind").value : state.selectedMachineKind);
      if (nameSel && nameSel.value) definition.name = nameSel.value;
      return compileDefinition(definition);
    }
    const name = (nameOv !== undefined ? nameOv : ($("automaton-name") ? $("automaton-name").value : "")).trim() || "Custom Automaton";
    const naturalLanguage = (nlOv !== undefined ? String(nlOv) : "").trim();
    if (!naturalLanguage) return toast("Choose a preset or structured definition first", true);
    const data = await postJson("aut-compile", "/api/automaton/compile", { name, naturalLanguage });
    if (data && data.automaton) {
      state.lastOrigin = typeof data.origin === "string" && data.origin ? data.origin : "ui";
      state.selectedState = data.automaton.currentState;
      applyAutomaton(data.automaton, data.frames, data.causalCutSeq);
      toast("Compiled: " + data.automaton.name);
      loadManifest();
      loadBreakpoints();
      loadMooreOptions();
    }
  }

  async function loadPreset(presetId) {
    const normalizedId = presetId === "moore-machine-b-1956" ? MOORE_B_PRESET.id : presetId;
    const catalogHas = Boolean(state.omcCatalog && Array.isArray(state.omcCatalog.presets) && state.omcCatalog.presets.some((p) => p && p.id === normalizedId));
    if (normalizedId === MOORE_B_PRESET.id && !catalogHas) return compileCurrent(MOORE_B_PRESET.name, MOORE_B_PRESET.naturalLanguage);
    const data = await postJson("omc-preset", "/api/omc/load-preset", { presetId: normalizedId });
    if (data && data.automaton) {
      state.lastOrigin = typeof data.origin === "string" && data.origin ? data.origin : "ui";
      state.selectedState = data.automaton.currentState;
      applyAutomaton(data.automaton, data.frames, data.causalCutSeq);
      toast("Loaded preset: " + data.automaton.name);
      loadManifest();
      loadMooreOptions();
    }
  }

  async function stepAutomaton(event, targetState) {
    if (!state.automaton) return;
    const data = await postJson("aut-step", "/api/automaton/step", {
      automatonId: state.automaton.automatonId, ...(event ? { event } : {}), ...(targetState ? { targetState } : {}),
    });
    if (data && data.automaton) {
      state.lastOrigin = typeof data.origin === "string" && data.origin ? data.origin : "ui";
      state.selectedState = data.automaton.currentState;
      applyAutomaton(data.automaton, data.frames, data.causalCutSeq);
      if (data.frame && data.frame.breakpointHit) toast("Breakpoint hit @ " + data.frame.toState + " (" + data.frame.event + ")");
      loadManifest();
    }
  }

  async function timeTravelTo(stepIndex) {
    if (!state.automaton) return;
    const data = await postJson("aut-tt", "/api/automaton/time-travel", { automatonId: state.automaton.automatonId, stepIndex });
    if (data && data.automaton) {
      state.lastOrigin = typeof data.origin === "string" && data.origin ? data.origin : "ui";
      state.selectedState = data.automaton.currentState;
      applyAutomaton(data.automaton, data.frames, data.causalCutSeq);
      toast(stepIndex === 0 ? "Reset to Step 0" : "Rewound to Step " + stepIndex);
      loadManifest();
    }
  }

  async function toggleFreeze() {
    if (!state.automaton) return;
    const data = await postJson("aut-freeze", "/api/automaton/freeze", { automatonId: state.automaton.automatonId, frozen: !state.automaton.frozen });
    if (data && data.automaton) {
      state.lastOrigin = typeof data.origin === "string" && data.origin ? data.origin : "ui";
      applyAutomaton(data.automaton, data.frames, data.causalCutSeq);
      toast(data.automaton.frozen ? "Automaton Frozen" : "Automaton Resumed");
    }
  }

  async function toggleEdgeBp(transitionId) {
    if (!state.automaton) return;
    const data = await postJson("aut-bp", "/api/automaton/toggle-breakpoint", { automatonId: state.automaton.automatonId, transitionId });
    if (data && data.automaton) {
      state.lastOrigin = typeof data.origin === "string" && data.origin ? data.origin : "ui";
      applyAutomaton(data.automaton, data.frames, data.causalCutSeq);
      toast("Toggled breakpoint on " + transitionId);
    }
  }

  // ---- Topbar, Presets, Canvas & Classic Moore Tables ----
  function renderTopbar() {
    const aut = state.automaton;
    if (!aut) return;
    const meta = window.MooreCanvas.getMooreMeta(aut).get(aut.currentState);
    const activePill = $("active-state-pill");
    activePill.textContent = (meta ? meta.qLabel + " · " : "") + aut.currentState;
    activePill.title = aut.currentState;
    $("step-counter").textContent = "Step " + aut.stepCount;
    const fb = $("frozen-badge");
    fb.textContent = aut.frozen ? "Frozen" : "Live";
    fb.className = "status-pill freeze-pill " + (aut.frozen ? "is-frozen" : "is-live");
    $("btn-freeze").textContent = aut.frozen ? "Resume (F)" : "Freeze (F)";
    $("btn-step").disabled = Boolean(aut.frozen);
    $("btn-step-back").disabled = aut.stepCount <= 0;
    const lb = $("liveness-badge");
    const ok = aut.liveness && aut.liveness.deadlockFree;
    lb.textContent = ok ? "Deadlock-Free ✓" : "Liveness Warning";
    lb.className = ok ? "liveness-badge" : "liveness-badge is-warn";
  }

  function renderPresetChips() {
    const wrap = $("preset-chips");
    clear(wrap);
    const activeName = state.automaton ? state.automaton.name : "";
    const presets = allPresetsList();
    for (const p of presets) {
      const isMoore = p.id === MOORE_B_PRESET.id;
      const shortName = isMoore ? "Moore Machine B (1956)" : p.name.replace(/^OMC\s+/i, "").replace(/\s+(Loop|Pipeline|Autonomous Build)/i, "");
      wrap.appendChild(el("button", {
        type: "button",
        className: "chip" + (isMoore ? " is-moore" : "") + (activeName === p.name ? " is-active" : ""),
        "data-testid": "preset-" + p.id,
        text: shortName,
        onClick: () => loadPreset(p.id),
      }));
    }
  }

  function renderCanvas() {
    if (!state.automaton || !window.MooreCanvas) return;
    const btnStyle = $("btn-canvas-style");
    btnStyle.textContent = state.canvasStyle === "ink" ? "Classic Ink" : "Colored Hatch";
    btnStyle.setAttribute("aria-pressed", state.canvasStyle === "ink" ? "false" : "true");
    window.MooreCanvas.render($("svg-stage"), {
      automaton: state.automaton, connectMode: state.connectMode, canvasStyle: state.canvasStyle, selectedState: state.selectedState,
    }, {
      onSelectState: (stateId) => {
        const direct = state.automaton.transitions.some((t) => t.from === state.automaton.currentState && t.to === stateId);
        if (state.selectedState === stateId && direct && !state.automaton.frozen) stepAutomaton(undefined, stateId);
        else { state.selectedState = stateId; renderCanvas(); renderMooreTablesFull(); if (state.activeTab === "spec") renderSpecTab(); }
      },
      onToggleBreakpoint: toggleEdgeBp,
      onStepEvent: stepAutomaton,
      onConnectEdge: openConnectDialog,
    });
    applyStageTransform();
    decorateSvgLabels();
  }

  function applyStageTransform() {
    const svg = document.querySelector("#svg-stage svg.automaton-svg");
    if (!svg) return;
    const z = state.zoom;
    svg.style.transformOrigin = "0 0";
    svg.style.transform = `translate(${z.tx}px, ${z.ty}px) scale(${z.scale})`;
    const resetBtn = $("btn-zoom-reset");
    if (resetBtn) resetBtn.textContent = Math.round(z.scale * 100) + "%";
  }

  function setStageZoom(nextScale, originClient) {
    const stage = $("svg-stage");
    const old = state.zoom.scale;
    const clamped = Math.max(0.25, Math.min(8, nextScale));
    if (!stage || clamped === old) return;
    const rect = stage.getBoundingClientRect();
    const cx = originClient ? originClient.x - rect.left : rect.width / 2;
    const cy = originClient ? originClient.y - rect.top : rect.height / 2;
    state.zoom.tx = cx - (cx - state.zoom.tx) * (clamped / old);
    state.zoom.ty = cy - (cy - state.zoom.ty) * (clamped / old);
    state.zoom.scale = clamped;
    applyStageTransform();
  }

  function resetStageZoom() {
    state.zoom = { scale: 1, tx: 0, ty: 0 };
    applyStageTransform();
  }

  function decorateSvgLabels() {
    const svg = document.querySelector("#svg-stage svg.automaton-svg");
    if (!svg) return;
    for (const text of Array.from(svg.querySelectorAll(".svg-node-sub"))) {
      if (text.dataset.truncated === "1") continue;
      const raw = text.textContent || "";
      if (raw.length > 18) {
        text.textContent = raw.slice(0, 16) + "…";
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        title.textContent = raw;
        text.appendChild(title);
        text.dataset.truncated = "1";
      }
    }
  }

  function renderStepperDock() {
    const aut = state.automaton;
    const outWrap = $("outgoing-chips");
    const ttWrap = $("time-travel-bar");
    clear(outWrap); clear(ttWrap);
    if (!aut) return;

    const outgoing = aut.transitions.filter((t) => t.from === aut.currentState);
    if (outgoing.length === 0) {
      outWrap.appendChild(el("span", { className: "muted-text", text: "Terminal accept state — press Reset (R) to replay." }));
    } else {
      for (const t of outgoing) {
        const chipText = `${t.event} → ${t.to}` + (t.breakpoint ? " ●BP" : "");
        outWrap.appendChild(el("button", {
          type: "button", className: "chip" + (t.breakpoint ? " is-bp" : " is-active"),
          "data-testid": "trigger-" + t.id, disabled: aut.frozen, title: chipText,
          text: chipText,
          onClick: () => stepAutomaton(t.event, t.to),
        }));
      }
    }

    ttWrap.appendChild(el("button", {
      type: "button", className: "chip" + (aut.stepCount === 0 ? " is-active" : ""),
      "data-testid": "tt-step-0", text: "0: " + aut.initialState, onClick: () => timeTravelTo(0),
    }));
    for (const f of [...state.frames].sort((a, b) => a.stepIndex - b.stepIndex)) {
      ttWrap.appendChild(el("button", {
        type: "button",
        className: "chip" + (f.stepIndex === aut.stepCount ? " is-active" : "") + (f.breakpointHit ? " is-bp" : ""),
        "data-testid": "tt-step-" + f.stepIndex, text: `${f.stepIndex}: ${f.event} → ${f.toState}`,
        onClick: () => timeTravelTo(f.stepIndex),
      }));
    }
  }

  function cycleTransitionInNl(fromId, eventName, nextTargetId) {
    const aut = state.automaton;
    if (!aut) return;
    const def = definitionFromAutomaton(aut);
    const tr = def.transitions.find((t) => t.from === fromId && t.event === eventName);
    if (tr) tr.to = nextTargetId;
    else def.transitions.push({ from: fromId, to: nextTargetId, event: eventName });
    compileDefinition(def);
  }

  function renderMooreTables() {
    const aut = state.automaton;
    const tWrap = $("transition-table-wrap");
    const oWrap = $("output-table-wrap");
    clear(tWrap); clear(oWrap);
    if (!aut) return;

    const metaMap = window.MooreCanvas.getMooreMeta(aut);
    const events = [];
    for (const t of aut.transitions) if (!events.includes(t.event)) events.push(t.event);
    const cols = events.slice(0, 5);
    const stateIds = aut.states.map((s) => s.id);

    const tRows = aut.states.map((s) => {
      const m = metaMap.get(s.id);
      const isCur = s.id === aut.currentState;
      const cells = [el("td", null, el("span", { className: "mono-text", text: m.isClassicQ ? m.qLabel : `${m.qLabel} (${s.id})` }))];
      for (const ev of cols) {
        const tr = aut.transitions.find((x) => x.from === s.id && x.event === ev);
        if (!tr) { cells.push(el("td", null, el("span", { className: "muted-text", text: "—" }))); continue; }
        const tm = metaMap.get(tr.to);
        cells.push(el("td", null, el("button", {
          type: "button", className: "cell-btn" + (isCur ? " is-reachable" : ""),
          text: (tm ? tm.qLabel : tr.to) + (tr.breakpoint ? " ●" : ""),
          title: isCur ? `Step ${s.id} → ${tr.to}; Shift+Click cycles target` : `Shift+Click cycles target`,
          onClick: (e) => {
            if (e.shiftKey) cycleTransitionInNl(s.id, ev, stateIds[(stateIds.indexOf(tr.to) + 1) % stateIds.length]);
            else if (isCur && !aut.frozen) stepAutomaton(ev, tr.to);
            else { state.selectedState = tr.to; renderCanvas(); renderMooreTables(); if (state.activeTab === "spec") renderSpecTab(); }
          },
        })));
      }
      return el("tr", { className: isCur ? "is-active" : "" }, cells);
    });
    tWrap.appendChild(el("table", { className: "data-table" }, [
      el("thead", null, el("tr", null, [el("th", { text: "Prev State" }), ...cols.map((c) => el("th", { text: "In: " + c }))])),
      el("tbody", null, tRows),
    ]));

    const oRows = aut.states.map((s) => {
      const m = metaMap.get(s.id);
      const isCur = s.id === aut.currentState;
      const bCls = m.hasBp ? "badge badge-err" : m.isAccept ? "badge badge-ok" : "badge";
      return el("tr", { className: isCur ? "is-active" : "" }, [
        el("td", null, el("button", {
          type: "button", className: "cell-btn" + (isCur ? " is-reachable" : ""),
          text: m.isClassicQ ? m.qLabel : `${m.qLabel} · ${s.id}`,
          onClick: () => { state.selectedState = s.id; renderCanvas(); if (state.activeTab === "spec") renderSpecTab(); },
        })),
        el("td", null, el("span", { className: bCls, text: m.fullOut })),
      ]);
    });
    oWrap.appendChild(el("table", { className: "data-table" }, [
      el("thead", null, el("tr", null, [el("th", { text: "Present State" }), el("th", { text: "Output" })])),
      el("tbody", null, oRows),
    ]));
  }

  function renderMooreTablesFull() {
    renderMooreTables();
    renderAllTransitionEvents();
  }

  function renderAllTransitionEvents() {
    const aut = state.automaton;
    if (!aut) return;
    const events = [];
    for (const t of aut.transitions) if (!events.includes(t.event)) events.push(t.event);
    if (events.length <= 5) return;
    const tWrap = $("transition-table-wrap");
    clear(tWrap);
    const metaMap = window.MooreCanvas.getMooreMeta(aut);
    const stateIds = aut.states.map((s) => s.id);
    const rows = aut.states.map((s) => {
      const m = metaMap.get(s.id);
      const isCur = s.id === aut.currentState;
      const cells = [el("td", null, el("span", { className: "mono-text", text: m.isClassicQ ? m.qLabel : `${m.qLabel} (${s.id})`, title: s.id }))];
      for (const ev of events) {
        const tr = aut.transitions.find((x) => x.from === s.id && x.event === ev);
        if (!tr) { cells.push(el("td", null, el("span", { className: "muted-text", text: "—" }))); continue; }
        const tm = metaMap.get(tr.to);
        cells.push(el("td", null, el("button", {
          type: "button", className: "cell-btn" + (isCur ? " is-reachable" : ""),
          text: (tm ? tm.qLabel : tr.to) + (tr.breakpoint ? " ●" : ""),
          title: isCur ? `Step ${s.id} → ${tr.to}; Shift+Click cycles target` : `Shift+Click cycles target`,
          onClick: (e) => {
            if (e.shiftKey) cycleTransitionInNl(s.id, ev, stateIds[(stateIds.indexOf(tr.to) + 1) % stateIds.length]);
            else if (isCur && !aut.frozen) stepAutomaton(ev, tr.to);
            else { state.selectedState = tr.to; renderCanvas(); renderMooreTablesFull(); if (state.activeTab === "spec") renderSpecTab(); }
          },
        })));
      }
      return el("tr", { className: isCur ? "is-active" : "" }, cells);
    });
    tWrap.appendChild(el("table", { className: "data-table" }, [
      el("thead", null, el("tr", null, [el("th", { text: "Prev State" }), ...events.map((c) => el("th", { text: "In: " + c }))])),
      el("tbody", null, rows),
    ]));
  }

  // ---- Add State & Connect Edge Dialog (enumerated selects only) ----
  let formFieldSeq = 0;
  function formSelectField(fields, label, choices, preferred, placeholder) {
    const fieldId = "graph-field-" + (++formFieldSeq);
    const select = el("select", { id: fieldId, className: "select", "aria-label": label });
    fillSelect(select, choices, preferred, placeholder);
    fields.appendChild(el("div", { className: "form-field" }, [el("label", { className: "field-label", for: fieldId, text: label }), select]));
    return select;
  }

  function hasDuplicateTransition(transitions, from, to, event, guard) {
    const normGuard = guard || "";
    return (transitions || []).some((t) => t.from === from && t.to === to && t.event === event && (t.guard || "") === normGuard);
  }

  function addStateFromStructuredBar() {
    const aut = state.automaton;
    if (!aut) return toast("Load a preset first", true);
    const id = $("struct-state").value;
    if (!id) return toast("All enumerated state candidates are already used", true);
    const def = definitionFromAutomaton(aut, $("struct-machine-kind").value);
    def.states.push({ id, kind: $("struct-kind").value || "normal", output: $("struct-output").value || "0", breakpointTools: [] });
    compileDefinition(def);
  }

  function addTransitionFromStructuredBar() {
    const aut = state.automaton;
    if (!aut) return toast("Load a preset first", true);
    const from = $("struct-from").value, to = $("struct-to").value, event = $("struct-event").value;
    if (!from || !to || !event) return toast("Select from state, to state and event", true);
    const def = definitionFromAutomaton(aut, $("struct-machine-kind").value);
    const guard = $("struct-guard").value;
    if (hasDuplicateTransition(def.transitions, from, to, event, guard)) {
      return toast(`Transition ${from} → ${to} on ${event}${guard ? " [" + guard + "]" : ""} already exists`, true);
    }
    def.transitions.push({ from, to, event, ...(guard ? { guard } : {}) });
    compileDefinition(def);
  }

  function openAddStateDialog() {
    const dlg = $("graph-dialog"), fields = $("graph-dialog-fields");
    if (!state.options) return toast("Enumerated options are still loading", true);
    $("graph-dialog-title").textContent = "Add State to Automaton";
    clear(fields);
    const aut = state.automaton;
    const existingIds = new Set(aut ? aut.states.map((s) => s.id) : []);
    const idIn = formSelectField(fields, "New State (enumerated)", optionChoices("stateNameCandidates").filter((c) => !existingIds.has(c.value)));
    const kindIn = formSelectField(fields, "State Kind", optionChoices("stateKinds"), "normal");
    const outIn = formSelectField(fields, "State Output", optionChoices("outputs"), "0");
    const fromIn = formSelectField(fields, "Connect From", aut ? aut.states.map((s) => s.id) : [], aut ? aut.currentState : undefined);
    const evIn = formSelectField(fields, "Event", optionChoices("events"), "next");
    $("graph-dialog-form").onsubmit = (e) => {
      e.preventDefault();
      if (!idIn.value || !state.automaton) return toast("All enumerated state candidates are already used", true);
      const def = definitionFromAutomaton(state.automaton, $("struct-machine-kind") ? $("struct-machine-kind").value : state.selectedMachineKind);
      def.states.push({ id: idIn.value, kind: kindIn.value, output: outIn.value, breakpointTools: [] });
      def.transitions.push({ from: fromIn.value, to: idIn.value, event: evIn.value });
      dlg.close();
      compileDefinition(def);
    };
    dlg.showModal();
    idIn.focus();
  }

  function openConnectDialog(fromId, toId) {
    const dlg = $("graph-dialog"), fields = $("graph-dialog-fields");
    if (!state.options) return toast("Enumerated options are still loading", true);
    $("graph-dialog-title").textContent = `Connect ${fromId} → ${toId}`;
    clear(fields);
    const evIn = formSelectField(fields, "Input / Event Symbol", optionChoices("events"), "advance");
    const guardIn = formSelectField(fields, "Guard (optional)", optionChoices("guards"), "", "No guard");
    const actionIn = formSelectField(fields, "Action (optional)", optionChoices("transitionActions"), "", "No action");
    $("graph-dialog-form").onsubmit = (e) => {
      e.preventDefault();
      if (!state.automaton) return;
      const def = definitionFromAutomaton(state.automaton, $("struct-machine-kind") ? $("struct-machine-kind").value : state.selectedMachineKind);
      const event = evIn.value || "advance";
      if (hasDuplicateTransition(def.transitions, fromId, toId, event, guardIn.value)) {
        toast(`Transition ${fromId} → ${toId} on ${event}${guardIn.value ? " [" + guardIn.value + "]" : ""} already exists`, true);
        return;
      }
      def.transitions.push({
        from: fromId, to: toId, event,
        ...(guardIn.value ? { guard: guardIn.value } : {}),
        ...(actionIn.value ? { action: actionIn.value } : {}),
      });
      dlg.close();
      compileDefinition(def);
    };
    dlg.showModal();
    evIn.focus();
  }

  // ---- TAB 1: Spec & Agent API ----
  async function loadManifest() {
    const data = await apiFetch("manifest", "/api/automaton/agent-manifest");
    if (data) { state.manifest = data; if (state.activeTab === "spec") renderSpecTab(); }
  }

  function renderSpecTab() {
    const host = $("panel-spec");
    clear(host);
    const aut = state.automaton;
    if (!aut) { host.appendChild(el("p", { className: "muted-text", text: "Loading active automaton…" })); return; }

    const st = aut.states.find((s) => s.id === state.selectedState) || aut.states[0];
    const m = window.MooreCanvas.getMooreMeta(aut).get(st.id);

    host.appendChild(card(`State Inspector · ${m.qLabel} (${st.id})`, el("span", { className: "badge badge-accent", text: st.kind }), [
      el("div", { className: "kpi-grid" }, [kpi(m.fullOut, "Moore Output"), kpi(aut.states.length, "States"), kpi(aut.transitions.length, "Transitions")]),
      el("p", { className: "muted-text", text: st.breakpointTools.length ? "Breakpoint Tools: " + st.breakpointTools.join(", ") : st.description }),
    ]));

    host.appendChild(card("Transition Breakpoints", el("span", { className: "subcard-hint", text: "Toggle pause gate per edge" }),
      el("div", { className: "list-scroll" }, aut.transitions.map((t) => el("div", { className: "list-item" }, [
        el("span", { className: "mono-text", text: `${t.from} → ${t.to} [${t.event}]` + (t.guard ? ` if ${t.guard}` : "") }),
        el("button", { type: "button", className: "btn btn-sm" + (t.breakpoint ? " btn-danger" : ""), text: t.breakpoint ? "BP: ON" : "BP: OFF", onClick: () => toggleEdgeBp(t.id) }),
      ]))),
    ));

    host.appendChild(card("Mermaid stateDiagram-v2",
      el("button", { type: "button", className: "btn btn-sm", text: "Copy Mermaid", onClick: () => copyText(aut.mermaid, "Mermaid spec") }),
      el("pre", { className: "code-block", text: aut.mermaid }),
    ));

    const man = state.manifest;
    const cmds = [];
    if (man && man.quickCommands) {
      for (const [k, cmd] of Object.entries(man.quickCommands)) {
        if (!cmd) continue;
        const [method, url, ...rest] = String(cmd).split(" ");
        const curlCmd = method === "GET" ? `curl -s ${url}` : `curl -s -X ${method} ${url} -H "Content-Type: application/json" -d '${rest.join(" ")}'`;
        cmds.push(el("div", { className: "list-item" }, [
          el("span", { className: "mono-text", text: `${k}: ${method} ${url.replace(man.baseUrl, "")}` }),
          el("button", { type: "button", className: "btn btn-sm", text: "Copy curl", onClick: () => copyText(curlCmd, k + " curl") }),
        ]));
      }
    }
    host.appendChild(card("Agent Co-Pilot API & MCP", el("span", { className: "badge badge-ok", text: man ? man.mcpServerAlias : "svc-vis-b" }),
      el("div", { className: "list-scroll" }, cmds), { "data-testid": "agent-api-bar" },
    ));

    if (window.DebuggerTracks && typeof window.DebuggerTracks.renderTimeMachineCard === "function") {
      host.appendChild(window.DebuggerTracks.renderTimeMachineCard(getTracksCtx()));
    }
  }

  function getTracksCtx() {
    return {
      el, card, postJson, toast, apiFetch,
      getAutomaton: () => state.automaton,
      getFrames: () => state.frames,
      getActiveTab: () => state.activeTab,
      applyAutomaton,
      loadAutomatonList,
      renderSpecTab,
      renderDebugTab,
      renderOmcTab,
      renderXrayTab,
    };
  }

  // ---- TAB 2: OMC Parity (100%) ----
  async function loadOmcCatalog(refresh) {
    const data = await apiFetch("omc-cat", "/api/omc/catalog" + (refresh ? "?refresh=1" : ""));
    if (data) { state.omcCatalog = data; renderPresetChips(); if (state.activeTab === "omc") renderOmcTab(); }
  }

  function renderOmcTab() {
    const host = $("panel-omc");
    clear(host);
    const cat = state.omcCatalog;
    if (!cat) { host.appendChild(el("p", { className: "muted-text", text: "Loading OMC catalog…" })); return; }

    host.appendChild(el("div", { className: "kpi-grid" }, [
      kpi(`${cat.subsystemsSupported}/${cat.subsystemsTotal}`, "OMC Subsystems"),
      kpi(cat.coveragePct + "%", "Parity Coverage"),
      kpi("v" + cat.omcVersion, "OMC Version"),
      kpi(cat.totalSourceFiles, "Source Files"),
    ]));

    const filterIn = el("input", {
      className: "input", type: "search", value: state.omcFilter, placeholder: "Filter 30 OMC subsystems…",
      "aria-label": "Filter 30 OMC subsystems",
      onInput: (e) => { state.omcFilter = e.target.value; renderOmcTab(); },
    });
    const q = state.omcFilter.trim().toLowerCase();
    const filtered = (cat.subsystems || []).filter((s) => !q || s.name.toLowerCase().includes(q) || s.category.toLowerCase().includes(q) || s.debuggerIntegration.toLowerCase().includes(q));
    const tbl = el("table", { className: "data-table" }, [
      el("thead", null, el("tr", null, [el("th", { text: "Subsystem" }), el("th", { text: "Cat" }), el("th", { text: "Files" }), el("th", { text: "Integration" })])),
      el("tbody", null, filtered.map((s) => el("tr", null, [
        el("td", null, el("span", { className: "mono-text", text: s.name })),
        el("td", null, el("span", { className: "badge", text: s.category })),
        el("td", null, el("span", { className: "mono-text", text: String(s.fileCount) })),
        el("td", { text: s.debuggerIntegration }),
      ]))),
    ]);
    host.appendChild(card(`Subsystem Matrix (${filtered.length}/${cat.subsystemsTotal})`,
      el("button", { type: "button", className: "btn btn-sm", text: "Rescan", onClick: () => loadOmcCatalog(true) }),
      [filterIn, el("div", { className: "list-scroll" }, tbl)],
    ));

    const primBody = [];
    for (const [lbl, arr] of [["Skills", cat.skillsDiscovered || []], ["Agents", cat.agentModulesDiscovered || []], ["Hooks", cat.hookModulesDiscovered || []]]) {
      primBody.push(el("span", { className: "field-label", text: `${lbl} (${arr.length})` }));
      primBody.push(el("div", { className: "chip-row" }, arr.slice(0, 14).map((x) => el("span", { className: "badge", text: x }))));
    }
    host.appendChild(card("Discovered OMC Primitives", null, primBody));

    const allPresets = allPresetsList();
    host.appendChild(card("1-Click State Machine Presets", null, el("div", { className: "preset-card-grid" }, allPresets.map((p) => el("div", { className: "preset-card" }, [
      el("div", { className: "subcard-head" }, [el("strong", { text: p.name }), el("span", { className: "badge", text: p.omcSubsystem })]),
      el("p", { className: "preset-card-desc", text: p.description }),
      el("button", { type: "button", className: "btn btn-sm btn-primary", text: "Load Automaton", onClick: () => loadPreset(p.id) }),
    ])))));
  }

  // ---- TAB 3: Breakpoints, Hooks & Effects ----
  async function loadBreakpoints() {
    const [bp, sp, cs] = await Promise.all([
      apiFetch("bp-list", "/api/breakpoints").catch(() => null),
      apiFetch("span-list", "/api/step/spans?limit=15").catch(() => null),
      apiFetch("claude-sess", "/api/claude/sessions").catch(() => null),
    ]);
    if (bp) state.breakpoints = bp.rules || [];
    if (sp) state.spans = sp.spans || [];
    if (cs) state.claudeSessions = cs;
    if (state.activeTab === "debug") renderDebugTab();
  }

  function renderDebugTab() {
    const host = $("panel-debug");
    clear(host);

    const patIn = el("select", { className: "select", "aria-label": "Breakpoint tool pattern" });
    const patChoices = optionChoices("breakpointToolPatterns");
    fillSelect(patIn, patChoices.length ? patChoices : ["^Bash$", "^Edit$", "^Write$", "^Read$", "^Task$", "^mcp__", "^.*"], "^Bash$");
    const actSel = el("select", { className: "select", "aria-label": "Breakpoint action" });
    const actionChoices = optionChoices("transitionActions");
    fillSelect(actSel, actionChoices.length ? actionChoices : ["pause", "deny", "allow", "mutate"], "pause");
    const reasonIn = el("select", { className: "select", "aria-label": "Breakpoint reason" });
    const reasonChoices = optionChoices("breakpointReasons");
    fillSelect(reasonIn, reasonChoices.length ? reasonChoices : ["Live step inspection gate", "Permission approval gate", "Verification gate", "Steering review gate"], "Live step inspection gate");

    host.appendChild(card(`Claude stream-json Breakpoints (${state.breakpoints.length})`, el("span", { className: "badge", text: `${state.spans.length} spans` }), [
      el("div", { className: "form-grid" }, [patIn, actSel, reasonIn]),
      el("div", { className: "row-inline" }, [
        el("button", { type: "button", className: "btn btn-primary btn-sm", text: "Add Breakpoint", onClick: async () => {
          const r = await postJson("bp-add", "/api/breakpoints", { toolPattern: patIn.value.trim(), action: actSel.value, reason: reasonIn.value.trim() });
          if (r) { toast("Added " + r.rule.ruleId); loadBreakpoints(); }
        } }),
        el("button", { type: "button", className: "btn btn-sm", text: "Test stream-json Ingest", onClick: async () => {
          const sample = [JSON.stringify({ type: "control_request", request_id: "req-" + Date.now(), request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "git status" } } })];
          const r = await postJson("step-ingest", "/api/step/ingest", { sessionId: "workbench-live", lines: sample });
          if (r) { toast("causalCutSeq #" + r.latestCausalCutSeq); loadBreakpoints(); }
        } }),
      ]),
      el("div", { className: "list-scroll" }, state.breakpoints.slice(0, 8).map((r) => el("div", { className: "list-item" }, [
        el("span", { className: "mono-text", text: `${r.toolPattern} → ${r.action}` }),
        el("span", { className: "badge" + (r.action === "pause" ? " badge-warn" : r.action === "deny" ? " badge-err" : " badge-ok"), text: r.ruleId }),
      ]))),
    ]));

    const cmdIn = el("select", { className: "select", "aria-label": "Hook command" });
    const cmdChoices = optionChoices("hookCommands");
    fillSelect(cmdIn, cmdChoices.length ? cmdChoices : ["bun packages/debugger/debugger-service/hooks/claude-reverse-hook.mjs", "bun plugins/omc-automaton-ide/hooks/ralph-stop-gate.mjs"]);
    const evIn = el("select", { className: "select", "aria-label": "Hook event" });
    const evChoices = optionChoices("hookEvents");
    fillSelect(evIn, evChoices.length ? evChoices : ["Stop", "PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop", "SessionStart", "Notification"], "Stop");
    const payIn = el("select", { className: "select", "aria-label": "Hook payload JSON" });
    const payChoices = optionChoices("hookPayloads");
    fillSelect(payIn, payChoices.length ? payChoices : [JSON.stringify({ hook_event_name: "Stop", session_id: "dbg-live" })]);
    const hookBody = [
      el("div", { className: "form-grid" }, [cmdIn, evIn]), payIn,
      el("div", { className: "row-inline" }, [el("button", { type: "button", className: "btn btn-primary btn-sm", text: "Run Hook Dry-Run", onClick: async () => {
        let payload = {};
        try { payload = JSON.parse(payIn.value || "{}"); } catch { return toast("Invalid enumerated payload", true); }
        const r = await postJson("hook-dry", "/api/hooks/dry-run", { command: cmdIn.value, event: evIn.value, payload });
        if (r) { state.hookDryRunResult = r; toast("Hook dry-run complete"); renderDebugTab(); }
      } })]),
    ];
    if (state.hookDryRunResult) hookBody.push(el("pre", { className: "code-block", text: JSON.stringify(state.hookDryRunResult, null, 2) }));
    host.appendChild(card("Hook Dry-Run (enumerated hook command)", null, hookBody));

    const effBody = [];
    if (state.effectResult && state.effectResult.branches) {
      effBody.push(el("div", { className: "list-scroll" }, state.effectResult.branches.map((b) => el("div", { className: "list-item" }, [
        el("span", { className: "mono-text", text: `${b.branchLabel} (${b.behavior})` }),
        el("span", { className: "badge badge-ok", text: "Score " + b.score }),
      ]))));
    }
    host.appendChild(card("effect_frame_v1 Branch Cloner", el("button", { type: "button", className: "btn btn-sm btn-primary", text: "Clone & Score", onClick: async () => {
      const r = await postJson("eff-clone", "/api/effects/clone-and-score", {
        sessionId: "workbench-eff", turnIndex: 1, toolName: "Bash", baseInput: { command: "bun test" },
        candidates: [
          { branchLabel: "Safe Dry-Run", inputPatch: { dryRun: true, timeoutMs: 8000 } },
          { branchLabel: "Read-Only Audit", inputPatch: { readOnly: true, timeoutMs: 5000 } },
          { branchLabel: "Unbounded Raw", inputPatch: { timeoutMs: 60000 } },
        ],
      });
      if (r) { state.effectResult = r; toast("Winner: " + (r.winner ? r.winner.branchLabel : "none")); renderDebugTab(); }
    } }), effBody));

    const portBody = [el("div", { className: "row-inline" }, ["codex-cli", "opencode", "antigravity"].map((target) => el("button", {
      type: "button", className: "btn btn-sm", text: "Port → " + target,
      onClick: async () => {
        const rule = state.breakpoints[0] || { ruleId: "bp-demo", toolPattern: "^Bash$", action: "pause", reason: "Demo gate", enabled: true, createdAt: new Date().toISOString() };
        const r = await postJson("port-tr", "/api/port/translate", { target, rule });
        if (r) { state.portResult = r.translated; renderDebugTab(); }
      },
    })))];
    if (state.portResult) portBody.push(el("pre", { className: "code-block", text: JSON.stringify(state.portResult, null, 2) }));
    if (state.claudeSessions) portBody.push(el("p", { className: "muted-text", text: `Claude Sessions: ${state.claudeSessions.projectCount} projects · ${state.claudeSessions.sessionFileCount} JSONL files` }));
    host.appendChild(card("Port-at-Boundary Translator", null, portBody));
  }

  // ---- TAB 4: CDP X-Ray & Harnesses ----
  async function loadXrayData(refreshProbe) {
    const [hp, ha, ho] = await Promise.all([
      apiFetch("h-probe", "/api/harnesses/probe" + (refreshProbe ? "?refresh=1" : "")).catch(() => null),
      apiFetch("h-audit", "/api/hooks/audit").catch(() => null),
      apiFetch("handoffs", "/api/handoffs?limit=15").catch(() => null),
    ]);
    if (hp) state.harnesses = hp;
    if (ha) state.hookAudit = ha;
    if (ho) state.handoffs = ho.handoffs || [];
    if (state.activeTab === "xray") renderXrayTab();
  }

  function renderXrayTab() {
    const host = $("panel-xray");
    clear(host);

    const hChips = el("div", { className: "chip-row" });
    if (state.harnesses && state.harnesses.harnesses) {
      for (const [id, info] of Object.entries(state.harnesses.harnesses)) {
        hChips.appendChild(el("span", { className: "badge " + (info.detected ? "badge-ok" : "badge-warn"), text: `${id}: ${info.detected ? (info.version || "ready").slice(0, 18) : "missing"}` }));
      }
    } else hChips.appendChild(el("span", { className: "muted-text", text: "Probing 6 harnesses…" }));
    host.appendChild(card("6-Harness Live Probe", el("button", { type: "button", className: "btn btn-sm", text: "Re-Probe", onClick: () => loadXrayData(true) }), hChips));

    const ha = state.hookAudit;
    host.appendChild(card("Workspace Hook Audit",
      el("span", { className: "badge " + (ha && ha.healthy ? "badge-ok" : "badge-warn"), text: ha ? (ha.healthy ? "Healthy" : "Issues") : "Pending" }),
      el("p", { className: "muted-text", text: ha ? `Files: ${ha.filesScanned} · Hooks: ${ha.totalHooks} · Mods: ${ha.totalMods} · Errors: ${ha.summary.errors} · Warnings: ${ha.summary.warnings}` : "Loading audit…" }),
    ));

    const base = window.location.origin + "/";
    const xrayUrl = el("input", { className: "input", type: "url", value: base, "data-testid": "xray-url", "aria-label": "X-Ray target URL" });
    const diffUrl = el("input", { className: "input", type: "url", value: base, placeholder: "Candidate URL", "aria-label": "Candidate URL for A/B diff" });
    const xBody = [
      el("div", { className: "form-grid" }, [xrayUrl, diffUrl]),
      el("div", { className: "row-inline" }, [
        el("button", { type: "button", className: "btn btn-primary btn-sm", "data-testid": "btn-run-xray", text: "Run Live CDP X-Ray", onClick: async () => {
          toast("Running Chrome CDP X-Ray…");
          const r = await postJson("cdp-xray", "/api/cdp/xray", { url: xrayUrl.value.trim(), includeCompact: true });
          if (r) { state.xrayResult = r; toast("CDP X-Ray complete"); renderXrayTab(); }
        } }),
        el("button", { type: "button", className: "btn btn-sm", text: "Run A/B Visual Diff", onClick: async () => {
          toast("Running Twin A/B Diff…");
          const r = await postJson("cdp-diff", "/api/cdp/diff", { baselineUrl: xrayUrl.value.trim(), candidateUrl: diffUrl.value.trim() });
          if (r) { state.diffResult = r; toast(r.regressionDetected ? "Regression detected" : "Zero regressions"); renderXrayTab(); }
        } }),
      ]),
    ];
    if (state.xrayResult && state.xrayResult.desktop) {
      const a = state.xrayResult.desktop.audit, f = state.xrayResult.findings;
      xBody.push(el("div", { className: "kpi-grid" }, [
        kpi(state.xrayResult.metrics.nodes, "DOM Nodes"), kpi(a.overflowOffenders, "Overflow"),
        kpi(a.lowContrastRisks, "Contrast Risks"), kpi(a.smallHitTargets, "Small Hits"),
        kpi(f.consoleErrors.length + f.pageErrors.length, "Runtime Errors"),
      ]));
    }
    if (state.diffResult) xBody.push(el("pre", { className: "code-block", text: JSON.stringify(state.diffResult.deltas, null, 2) }));
    host.appendChild(card("Live CDP Visual X-Ray Runner", null, xBody));

    const hoItems = state.handoffs.length
      ? state.handoffs.slice(0, 10).map((h) => el("div", { className: "list-item" }, [
          el("span", { className: "mono-text", text: `${h.loopId} #${h.iteration} · ${h.phase}` }),
          el("span", { className: "badge " + (h.passed ? "badge-ok" : "badge-err"), text: h.passed ? "PASS" : h.defectCount + " defects" }),
        ]))
      : [el("p", { className: "muted-text", text: "No dev-loop handoffs recorded yet." })];
    host.appendChild(card(`Ping-Pong Handoff Feed (${state.handoffs.length})`, null, el("div", { className: "list-scroll" }, hoItems)));
  }

  // ---- Tabs, Theme, Command Palette & Shortcuts ----
  const TAB_IDS = ["spec", "omc", "debug", "xray"];

  function switchTab(id) {
    state.activeTab = id;
    for (const tid of TAB_IDS) {
      const btn = $("tab-" + tid), panel = $("panel-" + tid), on = tid === id;
      btn.setAttribute("aria-selected", on ? "true" : "false");
      btn.tabIndex = on ? 0 : -1;
      panel.hidden = !on;
    }
    if (id === "spec") {
      renderSpecTab();
      if (window.DebuggerTracks) window.DebuggerTracks.loadBranches(getTracksCtx()).catch(() => {});
    }
    if (id === "omc") { if (!state.omcCatalog) loadOmcCatalog(false); renderOmcTab(); }
    if (id === "debug") { loadBreakpoints(); renderDebugTab(); }
    if (id === "xray") { loadXrayData(false); renderXrayTab(); }
  }

  function toggleTheme() {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    if (isLight) { document.documentElement.removeAttribute("data-theme"); try { localStorage.setItem("dbg-theme", "dark"); } catch {} }
    else { document.documentElement.setAttribute("data-theme", "light"); try { localStorage.setItem("dbg-theme", "light"); } catch {} }
    renderCanvas();
  }

  function openCmdK() {
    const dlg = $("cmdk-dialog"), search = $("cmdk-search"), list = $("cmdk-list");
    const presets = allPresetsList();
    const cmds = [
      { label: "Step Forward", hint: "Space", run: () => stepAutomaton() },
      { label: "Step Back", hint: "Rewind", run: () => state.automaton && timeTravelTo(Math.max(0, state.automaton.stepCount - 1)) },
      { label: "Freeze / Resume", hint: "F", run: toggleFreeze },
      { label: "Reset to Step 0", hint: "R", run: () => timeTravelTo(0) },
      { label: "Toggle Dark / Light Theme", hint: "T", run: toggleTheme },
      { label: "Toggle Colored Hatch / Classic Ink", hint: "Canvas", run: () => $("btn-canvas-style").click() },
      { label: "Add State to Canvas", hint: "Graph", run: openAddStateDialog },
      { label: "Tab: Spec & Agent API", hint: "Tab 1", run: () => switchTab("spec") },
      { label: "Tab: OMC 100% Parity", hint: "Tab 2", run: () => switchTab("omc") },
      { label: "Tab: Breakpoints, Hooks & Effects", hint: "Tab 3", run: () => switchTab("debug") },
      { label: "Tab: Live CDP X-Ray", hint: "Tab 4", run: () => switchTab("xray") },
      ...presets.map((p) => ({ label: "Load Preset: " + p.name, hint: p.omcSubsystem, run: () => loadPreset(p.id) })),
    ];
    const draw = () => {
      clear(list);
      const q = search.value.trim().toLowerCase();
      for (const c of cmds.filter((x) => !q || x.label.toLowerCase().includes(q) || x.hint.toLowerCase().includes(q))) {
        list.appendChild(el("button", { type: "button", className: "cmdk-item", onClick: () => { dlg.close(); c.run(); } }, [
          el("span", { text: c.label }), el("span", { className: "badge", text: c.hint }),
        ]));
      }
    };
    search.value = ""; search.oninput = draw; draw(); dlg.showModal(); search.focus();
  }

  function bindEvents() {
    $("btn-step").addEventListener("click", () => stepAutomaton());
    $("btn-step-back").addEventListener("click", () => state.automaton && timeTravelTo(Math.max(0, state.automaton.stepCount - 1)));
    $("btn-freeze").addEventListener("click", toggleFreeze);
    $("btn-reset").addEventListener("click", () => timeTravelTo(0));
    $("btn-theme").addEventListener("click", toggleTheme);
    window.addEventListener("omf:theme-applied", () => renderCanvas());
    $("btn-cmdk").addEventListener("click", openCmdK);
    const bindControlIcon = (id, action) => {
      const button = $(id);
      if (!button) return;
      button.addEventListener("click", async () => {
        try {
          const res = await fetch("/api/control-icons/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.ok === false) {
            toast(String(data.error || `${action} failed`), true);
            return;
          }
          if (action === "debug") switchTab("debug");
          toast(String(data.message || `${action} ok`), false);
          await loadAutomatonList().catch(() => {});
        } catch (err) {
          toast(`${action} failed: ${err instanceof Error ? err.message : String(err)}`, true);
        }
      });
    };
    bindControlIcon("btn-icon-record", "record");
    bindControlIcon("btn-icon-pause", "pause");
    bindControlIcon("btn-icon-debug", "debug");
    bindControlIcon("btn-icon-run", "run");
    $("btn-compile").addEventListener("click", () => compileCurrent());
    $("btn-add-state").addEventListener("click", openAddStateDialog);
    $("btn-struct-add-state").addEventListener("click", addStateFromStructuredBar);
    $("btn-struct-add-transition").addEventListener("click", addTransitionFromStructuredBar);
    $("struct-machine-kind").addEventListener("change", () => {
      state.selectedMachineKind = $("struct-machine-kind").value || "moore";
      renderStructuredControls();
    });
    $("btn-connect-mode").addEventListener("click", () => {
      state.connectMode = !state.connectMode;
      $("btn-connect-mode").setAttribute("aria-pressed", state.connectMode ? "true" : "false");
      $("canvas-hint").textContent = state.connectMode ? "Connect Mode ON: drag Node A → Node B to wire transition" : "Drag nodes · Shift+Drag to wire · Click edge pill for BP";
      renderCanvas();
    });
    $("btn-canvas-style").addEventListener("click", () => {
      state.canvasStyle = state.canvasStyle === "ink" ? "hatch" : "ink";
      try { localStorage.setItem("dbg-canvas-style", state.canvasStyle); } catch {}
      renderCanvas();
    });
    $("btn-reset-layout").addEventListener("click", () => {
      if (!state.automaton) return;
      window.MooreCanvas.resetLayout(state.automaton.automatonId);
      renderCanvas();
      toast("Reset diagram layout");
    });
    $("cmdk-close").addEventListener("click", () => $("cmdk-dialog").close());
    $("graph-dialog-cancel").addEventListener("click", () => $("graph-dialog").close());

    const automatonNameSel = $("automaton-name");
    if (automatonNameSel) {
      automatonNameSel.addEventListener("change", () => {
        const chosen = automatonNameSel.value;
        const match = (state.automata || []).find((a) => a.name === chosen);
        if (match && (!state.automaton || match.automatonId !== state.automaton.automatonId)) {
          loadAutomatonById(match.automatonId);
        }
      });
    }

    $("btn-zoom-in").addEventListener("click", () => setStageZoom(state.zoom.scale * 1.25));
    $("btn-zoom-out").addEventListener("click", () => setStageZoom(state.zoom.scale / 1.25));
    $("btn-zoom-reset").addEventListener("click", resetStageZoom);
    const stage = $("svg-stage");
    if (stage) {
      stage.addEventListener("wheel", (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        setStageZoom(state.zoom.scale * factor, { x: e.clientX, y: e.clientY });
      }, { passive: false });
      let pan = null;
      stage.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        if (e.target.closest(".svg-node, .svg-edge-pill, .svg-bp-chip")) return;
        pan = { x: e.clientX, y: e.clientY, tx: state.zoom.tx, ty: state.zoom.ty };
        if (stage.setPointerCapture) { try { stage.setPointerCapture(e.pointerId); } catch {} }
      });
      stage.addEventListener("pointermove", (e) => {
        if (!pan) return;
        state.zoom.tx = pan.tx + (e.clientX - pan.x);
        state.zoom.ty = pan.ty + (e.clientY - pan.y);
        applyStageTransform();
      });
      const endPan = (e) => {
        if (!pan) return;
        pan = null;
        if (stage.releasePointerCapture) { try { stage.releasePointerCapture(e.pointerId); } catch {} }
      };
      stage.addEventListener("pointerup", endPan);
      stage.addEventListener("pointercancel", endPan);
    }

    for (const tid of TAB_IDS) {
      const btn = $("tab-" + tid);
      btn.addEventListener("click", () => switchTab(tid));
      btn.addEventListener("keydown", (e) => {
        const idx = TAB_IDS.indexOf(tid);
        if (e.key === "ArrowRight") { e.preventDefault(); const n = TAB_IDS[(idx + 1) % TAB_IDS.length]; switchTab(n); $("tab-" + n).focus(); }
        if (e.key === "ArrowLeft") { e.preventDefault(); const n = TAB_IDS[(idx - 1 + TAB_IDS.length) % TAB_IDS.length]; switchTab(n); $("tab-" + n).focus(); }
      });
    }

    document.addEventListener("keydown", (e) => {
      const isCanvasStage = document.documentElement.dataset.embed === "canvas-stage";
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (isCanvasStage) return;
        e.preventDefault();
        openCmdK();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const active = document.activeElement;
      const tag = active ? active.tagName : "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (active && active.isContentEditable) || $("cmdk-dialog").open || $("graph-dialog").open) return;
      if (e.code === "Space" && tag !== "BUTTON" && tag !== "A") { e.preventDefault(); stepAutomaton(); }
      else if (e.key.toLowerCase() === "f") { e.preventDefault(); toggleFreeze(); }
      else if (e.key.toLowerCase() === "r") { e.preventDefault(); timeTravelTo(0); }
      else if (e.key.toLowerCase() === "t" && !isCanvasStage) { e.preventDefault(); toggleTheme(); }
      else if (e.key === "/" && !isCanvasStage) { e.preventDefault(); const focusTarget = $("struct-state") || $("automaton-name"); if (focusTarget) focusTarget.focus(); }
    });
  }

  async function init() {
    bindParentOriginHandshake();
    bindEvents();
    await Promise.all([loadAutomatonList(), loadOmcCatalog(false), loadManifest(), loadMooreOptions()]);
    renderSpecTab();
    if (window.DebuggerTracks) window.DebuggerTracks.loadBranches(getTracksCtx()).catch(() => {});
  }


  // ---- Invisible Symmetric Reverse-Driving SSE Sync (CLI / GUI / MCP / Hook -> V1 UI) ----
  let sseConn = null;
  let sseRefreshTimer = null;
  let sseReconnectTimer = null;
  let sseDisconnected = false;
  let pagehideBound = false;

  function sanitizeOriginTag(raw, fallback) {
    const clean = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._:-]/g, "")
      .slice(0, 24);
    return clean || fallback;
  }

  function cleanupReverseSync() {
    if (sseRefreshTimer) {
      clearTimeout(sseRefreshTimer);
      sseRefreshTimer = null;
    }
    if (sseReconnectTimer) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    if (sseConn) {
      try { sseConn.close(); } catch {}
      sseConn = null;
    }
    for (const ctrl of state.controllers.values()) {
      try { ctrl.abort(); } catch {}
    }
    state.controllers.clear();
  }

  async function connectReverseSync() {
    if (typeof EventSource === "undefined" || sseConn) return;
    if (!pagehideBound) {
      pagehideBound = true;
      window.addEventListener("pagehide", cleanupReverseSync);
      window.addEventListener("pageshow", (ev) => {
        if (ev && ev.persisted && !sseConn) {
          sseDisconnected = true;
          connectReverseSync();
        }
      });
    }
    const badge = $("frozen-badge");
    let ticket = "";
    try {
      const ticketRes = await fetch("/api/ui/watch/ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (ticketRes.ok) {
        const ticketData = await ticketRes.json();
        ticket = String(ticketData.ticket || "");
      }
    } catch {}
    if (!ticket) {
      if (badge) badge.dataset.reverseSync = "UI ⇄ CLI: Awaiting stream ticket";
      if (!sseReconnectTimer) {
        sseReconnectTimer = setTimeout(() => {
          sseReconnectTimer = null;
          connectReverseSync();
        }, 3000);
      }
      return;
    }
    if (sseConn) return;
    const es = new EventSource("/api/ui/watch?ticket=" + encodeURIComponent(ticket));
    sseConn = es;
    es.onerror = () => {
      sseDisconnected = true;
      try { es.close(); } catch {}
      if (sseConn === es) sseConn = null;
      if (sseRefreshTimer) {
        clearTimeout(sseRefreshTimer);
        sseRefreshTimer = null;
      }
      if (badge) badge.dataset.reverseSync = "UI ⇄ CLI: Reconnecting";
      if (!sseReconnectTimer) {
        sseReconnectTimer = setTimeout(() => {
          sseReconnectTimer = null;
          connectReverseSync();
        }, 3000);
      }
    };
    es.addEventListener("hello", () => {
      if (badge) badge.dataset.reverseSync = "UI ⇄ CLI: Live";
      if (sseDisconnected) {
        sseDisconnected = false;
        if (sseRefreshTimer) {
          clearTimeout(sseRefreshTimer);
          sseRefreshTimer = null;
        }
        state.lastCausalCutSeq = 0;
        state.lastOrigin = "ui";
        loadAutomatonList().catch(() => {});
      }
    });
    es.addEventListener("state-sync", (ev) => {
      let payload = null;
      try { payload = JSON.parse(ev.data); } catch { return; }
      if (typeof payload.causalCutSeq === "number" && Number.isFinite(payload.causalCutSeq) && payload.causalCutSeq >= 0) {
        if (payload.causalCutSeq < (state.lastCausalCutSeq ?? 0)) return;
        state.lastCausalCutSeq = Math.max(state.lastCausalCutSeq ?? 0, payload.causalCutSeq);
      }
      const origin = sanitizeOriginTag(payload.origin, "cli");
      state.lastOrigin = origin;
      const origTag = origin.toUpperCase();
      const verb = String(payload.verb || "sync").replace(/^step\./, "");
      const arrow = origin === "ui" ? "→" : "←";
      if (badge) badge.dataset.reverseSync = `UI ⇄ CLI Sync: ${arrow} ${origTag} ${verb}`;
      if (sseRefreshTimer) clearTimeout(sseRefreshTimer);
      sseRefreshTimer = setTimeout(() => {
        loadAutomatonList().catch(() => {});
        loadManifest().catch(() => {});
        if (state.activeTab === "debug") loadBreakpoints().catch(() => {});
      }, 40);
    });
    es.addEventListener("ui-command", (ev) => {
      let payload = null;
      try { payload = JSON.parse(ev.data); } catch { return; }
      const verb = String(payload.verb || "");
      const args = payload.args || {};
      if (verb === "ui.tab.set" && args.tab && TAB_IDS.includes(String(args.tab))) switchTab(String(args.tab));
      else if (verb === "ui.state.select" && args.stateId) {
        state.selectedState = String(args.stateId);
        renderCanvas();
        if (state.activeTab === "spec") renderSpecTab();
      } else if (verb === "ui.theme.set" && (args.theme === "light" || args.theme === "dark")) {
        if (args.theme === "dark") {
          document.documentElement.removeAttribute("data-theme");
        } else {
          document.documentElement.setAttribute("data-theme", "light");
        }
        try { localStorage.setItem("dbg-theme", args.theme); } catch {}
        renderCanvas();
      } else if (verb === "ui.cmdk.open" && document.documentElement.dataset.embed !== "canvas-stage") openCmdK();
      else if (verb === "ui.cmdk.close") { const d = $("cmdk-dialog"); if (d && d.open) d.close(); }
      else if (verb === "ui.toast" && args.message) toast(String(args.message), Boolean(args.isError));
      else if (verb === "ui.omc.filter") { state.omcFilter = String(args.query || ""); if (state.activeTab === "omc") renderOmcTab(); }
      else if (verb === "canvas.style.set" && (args.style === "hatch" || args.style === "ink")) {
        state.canvasStyle = args.style;
        try { localStorage.setItem("dbg-canvas-style", args.style); } catch {}
        renderCanvas();
      } else if (verb === "canvas.layout.reset" && state.automaton && window.MooreCanvas) {
        window.MooreCanvas.resetLayout(state.automaton.automatonId);
        renderCanvas();
      } else if (verb === "canvas.connectMode.set") {
        state.connectMode = Boolean(args.enabled);
        const btnConnect = $("btn-connect-mode");
        if (btnConnect) btnConnect.setAttribute("aria-pressed", state.connectMode ? "true" : "false");
        const hint = $("canvas-hint");
        if (hint) hint.textContent = state.connectMode ? "Connect Mode ON: drag Node A → Node B to wire transition" : "Drag nodes · Shift+Drag to wire · Click edge pill for BP";
        renderCanvas();
      }
    });
  }

  init();
  connectReverseSync();
})();
