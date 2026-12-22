const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const PANEL_ID = "main";
const PANEL_TITLE = "Moore Automata";
const PANEL_DESCRIPTION = "OpenCode Right Side Panel for Moore Automata (zero chat — the Moore Graph replaces the entire OpenCode chat space via GET /?embed=canvas-stage or /?panels=1; desktop-panel tabs: Graph, Full Shell, Harnesses, Spec & Builder; Main Shell Side Panel: Spec & API, OMC Parity, Hooks & BP, CDP X-Ray)";
const DEFAULT_DEBUGGER_URL = "http://127.0.0.1:4129";
const MAIN_GRAPH_SLOT_QUERY = "/?embed=canvas-stage";
const FULL_GRAPH_QUERY = "/?panels=1";
const SIDE_PANEL_SECTIONS = [
    "Graph",
    "Full Shell",
    "Harnesses",
    "Spec & Builder",
    "Main Shell Side Panel (Spec & API, OMC Parity, Hooks & BP, CDP X-Ray)",
];
const VIEW_IDS = ["canvas", "remote", "harnesses", "builder"];
const REVIEW_PANEL = "review:changes";
const ORCHESTRATORS_PANEL = "orchestrator-backlog:main";
const TERMINAL_PANEL = "terminal:main";
const AUTO_REFRESH_SECONDS = 15;
const SCHEME_CYCLE = ["system", "dark", "light"];

function asText(value, fallback) {
    return typeof value === "string" && value.length > 0 ? value : fallback;
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function errText(err) {
    if (!err) return "Unknown error";
    if (typeof err.message === "string" && err.message.length > 0) return err.message;
    return String(err);
}

function schemeGlyph(scheme) {
    if (scheme === "dark") return "☾";
    if (scheme === "light") return "☀";
    return "◐";
}

module.exports = plugin.defineWindow((ctx) => {
    const App = ctx.GetService("App");
    const Http = ctx.GetService("Http");
    const System = ctx.GetService("System");
    const Theme = ctx.GetService("Theme");
    const Toast = ctx.GetService("Toast");
    const Layout = ctx.GetService("Layout");
    const Embeds = ctx.GetService("Embeds");
    const changed = ctx.CreateSignal();
    const signalConnections = [];

    let disposed = false;
    let seq = 0;
    let activeView = "canvas";
    let remotePanels = 2;
    let discovery = null;
    let discoveryError = "";
    let discoveryLoading = false;
    let discoveryAttempted = false;
    let attachingId = "";
    let attached = null;
    let panelOpen = false;
    let debuggerOnline = false;
    let lastUpdated = 0;
    let autoRefreshEnabled = false;
    let autoRefreshHandle = null;
    let windowFocused = true;
    let windowVisible = true;
    let embedError = "";
    let builderOptions = null;
    let builderAutomaton = null;
    let builderLoading = false;
    let builderBusy = false;
    let builderRev = 0;
    const builder = { name: "", machineKind: "moore", stateId: "", kind: "normal", output: "0", from: "", to: "", event: "advance", guard: "", action: "" };
    const embeds = { canvas: null, remote: null };
    const embedBusy = { canvas: false, remote: false };
    const embedAttempted = { canvas: false, remote: false };
    const embedDirty = { canvas: false, remote: false };

    function bumpBuilder() {
        builderRev += 1;
        fire();
    }

    function fire() {
        if (!disposed) changed.Fire();
    }

    function options() {
        try {
            return ctx.options && typeof ctx.options === "object" ? ctx.options : {};
        } catch {
            return {};
        }
    }

    function debuggerUrl() {
        const configured = asText(options().debuggerUrl, DEFAULT_DEBUGGER_URL);
        return configured.replace(/\/+$/, "");
    }

    function currentScheme() {
        try {
            if (Theme && typeof Theme.Scheme === "function") return Theme.Scheme();
            return Theme && Theme.IsDark && Theme.IsDark() ? "dark" : "light";
        } catch {
            return "system";
        }
    }

    function isDarkNow() {
        try {
            return Boolean(Theme && Theme.IsDark && Theme.IsDark());
        } catch {
            return false;
        }
    }

    function canvasUrl() {
        return debuggerUrl() + MAIN_GRAPH_SLOT_QUERY + "&theme=" + (isDarkNow() ? "dark" : "light");
    }

    function fullGraphUrl() {
        return debuggerUrl() + FULL_GRAPH_QUERY + "&theme=" + (isDarkNow() ? "dark" : "light");
    }

    function remoteUrl() {
        return debuggerUrl() + "/?panels=" + String(remotePanels) + "&theme=" + (isDarkNow() ? "dark" : "light");
    }

    function harnesses() {
        return discovery && Array.isArray(discovery.harnesses) ? discovery.harnesses : [];
    }

    function sortedHarnesses() {
        const list = harnesses().slice();
        list.sort(function (a, b) {
            const sa = a && a.supported ? 1 : 0;
            const sb = b && b.supported ? 1 : 0;
            if (sa !== sb) return sb - sa;
            const ra = a && a.running ? 1 : 0;
            const rb = b && b.running ? 1 : 0;
            if (ra !== rb) return rb - ra;
            return asText(a && a.name, "").localeCompare(asText(b && b.name, ""));
        });
        return list;
    }

    function cancelAutoRefresh() {
        if (autoRefreshHandle == null) return;
        const handle = autoRefreshHandle;
        autoRefreshHandle = null;
        try {
            if (typeof task !== "undefined" && task && typeof task.cancel === "function") {
                task.cancel(handle);
            } else if (handle && typeof handle.cancel === "function") {
                handle.cancel();
            }
        } catch {}
    }

    function autoRefreshTick() {
        autoRefreshHandle = null;
        if (disposed || !panelOpen || !autoRefreshEnabled) return;
        if (!discoveryLoading && windowFocused && windowVisible) {
            task.spawn(function () {
                return refreshAll(false);
            });
        }
        scheduleAutoRefresh();
    }

    function scheduleAutoRefresh() {
        if (disposed || !panelOpen || !autoRefreshEnabled || !windowFocused || !windowVisible || autoRefreshHandle != null) return;
        if (typeof task === "undefined" || !task || typeof task.delay !== "function") return;
        try {
            autoRefreshHandle = task.delay(AUTO_REFRESH_SECONDS, autoRefreshTick);
        } catch {
            autoRefreshHandle = null;
        }
    }

    async function loadBuilderData() {
        if (disposed || builderLoading) return;
        builderLoading = true;
        try {
            const base = debuggerUrl();
            const results = await Promise.all([
                Http.FetchAsync({ url: base + "/api/moore/options", method: "GET", timeout: 8 }),
                Http.FetchAsync({ url: base + "/api/automaton/list", method: "GET", timeout: 8 }),
            ]);
            if (disposed) return;
            const optsRes = results[0];
            const listRes = results[1];
            if (optsRes && optsRes.ok && optsRes.json && optsRes.json.options) {
                builderOptions = optsRes.json.options;
                debuggerOnline = true;
            }
            if (listRes && listRes.ok && listRes.json && listRes.json.active) {
                builderAutomaton = listRes.json.active;
                debuggerOnline = true;
            }
            fire();
        } catch {
            // refreshAll handles connectivity errors and status indicators
        } finally {
            builderLoading = false;
        }
    }

    async function refreshAll(forceFresh) {
        if (disposed || (discoveryLoading && forceFresh !== "force")) return;
        const mySeq = ++seq;
        discoveryAttempted = true;
        discoveryLoading = true;
        discoveryError = "";
        fire();
        try {
            const base = debuggerUrl();
            const discoverUrl = base + "/api/harnesses/discover" + (forceFresh === "force" ? "?refresh=1" : "");
            const needBuilderData = forceFresh === "force" || (activeView === "builder" && !builderLoading);
            const requests = [
                Http.FetchAsync({ url: base + "/api/health", method: "GET", timeout: 4 }),
                Http.FetchAsync({ url: discoverUrl, method: "GET", timeout: 30 }),
            ];
            if (needBuilderData) {
                requests.push(Http.FetchAsync({ url: base + "/api/moore/options", method: "GET", timeout: 8 }));
                requests.push(Http.FetchAsync({ url: base + "/api/automaton/list", method: "GET", timeout: 8 }));
            }
            const results = await Promise.all(requests);
            if (disposed || mySeq !== seq) return;
            const health = results[0];
            const disc = results[1];
            const optsRes = needBuilderData ? results[2] : null;
            const listRes = needBuilderData ? results[3] : null;
            debuggerOnline = Boolean(health && health.ok);
            if (optsRes && optsRes.ok && optsRes.json && optsRes.json.options) builderOptions = optsRes.json.options;
            if (listRes && listRes.ok && listRes.json && listRes.json.active) builderAutomaton = listRes.json.active;
            if (disc && disc.ok && disc.json && Array.isArray(disc.json.harnesses)) {
                discovery = disc.json;
                const discoveredAttached = disc.json.attached || null;
                if (discoveredAttached || !attached) attached = discoveredAttached;
            } else {
                discoveryError = disc && disc.error ? disc.error : "HTTP " + (disc ? disc.status : 0);
            }
            lastUpdated = Date.now();
        } catch (err) {
            if (disposed || mySeq !== seq) return;
            discoveryError = errText(err);
            debuggerOnline = false;
        } finally {
            if (mySeq === seq) {
                discoveryLoading = false;
                fire();
            }
        }
    }

    function startAutoRefresh() {
        if (disposed || !panelOpen) return;
        autoRefreshEnabled = true;
        scheduleAutoRefresh();
    }

    async function dispatchTheme(theme) {
        if (disposed) return;
        try {
            await Http.FetchAsync({
                url: debuggerUrl() + "/api/reverse/dispatch",
                method: "POST",
                json: { verb: "ui.theme.set", origin: "ui", args: { theme: theme } },
                timeout: 5,
            });
        } catch {}
    }

    async function reloadEmbed(kind) {
        if (disposed || !Embeds || typeof Embeds.Available !== "function" || !Embeds.Available()) return;
        const id = embeds[kind];
        if (id) {
            try {
                Embeds.Navigate(id, kind === "canvas" ? canvasUrl() : remoteUrl());
                embedError = "";
            } catch (err) {
                embedError = errText(err);
            }
            fire();
            return;
        }
        await ensureEmbed(kind, true);
    }

    async function ensureEmbed(kind, force) {
        if (disposed || embedBusy[kind] || !Embeds || typeof Embeds.Available !== "function" || !Embeds.Available()) return;
        if (embeds[kind] && !force) return;
        embedAttempted[kind] = true;
        embedBusy[kind] = true;
        embedError = "";
        try {
            if (embeds[kind]) {
                try {
                    Embeds.Close(embeds[kind]);
                } catch {}
                embeds[kind] = null;
            }
            const url = kind === "canvas" ? canvasUrl() : remoteUrl();
            const title = kind === "canvas" ? "Moore Automaton canvas" : "Moore Automata remote web";
            const id = await Embeds.CreateAsync({ url: url, title: title, backgroundColor: "bg-base" });
            if (disposed) {
                try {
                    Embeds.Close(id);
                } catch {
                    return;
                }
                return;
            }
            embeds[kind] = id;
            embedDirty[kind] = false;
        } catch (err) {
            embedError = errText(err);
        } finally {
            embedBusy[kind] = false;
            fire();
        }
    }

    async function attachTo(harnessId) {
        if (disposed) return;
        if (!harnessId) {
            try {
                await Http.FetchAsync({ url: debuggerUrl() + "/api/harnesses/detach", method: "POST", json: {}, timeout: 10 });
            } catch (err) {
                Toast.Error(PANEL_TITLE, errText(err));
            }
            attached = null;
            fire();
            return;
        }
        const target = harnesses().find(function (item) {
            return item && item.id === harnessId;
        });
        if (target && !target.supported) {
            Toast.Error("Unsupported harness", target.name + " has no Moore Automata adapter yet.");
            fire();
            return;
        }
        attachingId = harnessId;
        fire();
        try {
            const res = await Http.FetchAsync({
                url: debuggerUrl() + "/api/harnesses/debug/attach",
                method: "POST",
                json: { harnessId: harnessId },
                timeout: 30,
            });
            if (res && res.ok && res.json && res.json.ok) {
                const body = res.json;
                attached = body.attached || {
                    harnessId: asText(body.harnessId, harnessId),
                    sessionId: asText(body.sessionId, "default"),
                    name: target ? asText(target.name, harnessId) : asText(body.adapter && body.adapter.title, harnessId),
                    kind: target ? target.kind : body.adapter && body.adapter.kind,
                    supported: target ? target.supported !== false : true,
                    automatonId: body.automatonId || (body.automaton && body.automaton.automatonId) || null,
                    attachedAt: new Date().toISOString(),
                };
                Toast.Success(PANEL_TITLE, "Attached to " + (target ? target.name : harnessId));
            } else {
                Toast.Error(PANEL_TITLE, res && res.json && res.json.error ? res.json.error : res && res.error ? res.error : "Attach failed");
            }
        } catch (err) {
            Toast.Error(PANEL_TITLE, errText(err));
        } finally {
            attachingId = "";
            fire();
        }
    }

    function connectSignal(signal, handler) {
        if (!signal || typeof signal.Connect !== "function") return;
        try {
            const connection = signal.Connect(handler);
            if (connection && typeof connection.Disconnect === "function") signalConnections.push(connection);
        } catch {}
    }

    connectSignal(Theme && Theme.Changed, function () {
        if (disposed) return;
        const theme = isDarkNow() ? "dark" : "light";
        if (embeds.canvas || embeds.remote) {
            if (activeView !== "canvas" && embeds.canvas) embedDirty.canvas = true;
            if (activeView !== "remote" && embeds.remote) embedDirty.remote = true;
            task.spawn(function () {
                return dispatchTheme(theme);
            });
        }
        fire();
    });
    connectSignal(ctx.FocusChanged, function (focused) {
        windowFocused = focused !== false;
        if (!windowFocused || disposed) {
            cancelAutoRefresh();
            return;
        }
        if (!windowVisible || !panelOpen) return;
        task.spawn(function () {
            return refreshAll(false);
        });
        startAutoRefresh();
    });
    function onVisibilityChanged(visible) {
        windowVisible = visible !== false;
        if (!windowVisible || disposed) {
            cancelAutoRefresh();
            return;
        }
        if (!windowFocused || !panelOpen) return;
        task.spawn(function () {
            return refreshAll(false);
        });
        startAutoRefresh();
    }
    if (App && App.VisibilityChanged) connectSignal(App.VisibilityChanged, onVisibilityChanged);
    try {
        const WindowService = ctx.GetService("Window");
        if (WindowService && WindowService.VisibilityChanged) {
            connectSignal(WindowService.VisibilityChanged, onVisibilityChanged);
        }
    } catch {}
    connectSignal(Embeds && Embeds.Changed, function () {
        fire();
    });
    ctx.Disposing.Connect(function () {
        disposed = true;
        autoRefreshEnabled = false;
        cancelAutoRefresh();
        while (signalConnections.length > 0) {
            const connection = signalConnections.pop();
            try {
                connection.Disconnect();
            } catch {}
        }
        for (const kind of ["canvas", "remote"]) {
            if (embeds[kind]) {
                try {
                    Embeds.Close(embeds[kind]);
                } catch {}
                embeds[kind] = null;
            }
        }
    });

    const titlebarItem = ctx.AddTitlebarItem({
        id: "theme",
        alwaysInTitlebar: true,
        show: function () {
            changed.Version();
            const scheme = currentScheme();
            return {
                label: schemeGlyph(scheme),
                title: "Moore Automata theme: " + scheme + " (click to cycle system, dark, light)",
                icon: "appearance",
            };
        },
        run: function () {
            try {
                const scheme = currentScheme();
                const index = SCHEME_CYCLE.indexOf(scheme);
                const next = SCHEME_CYCLE[(index + 1) % SCHEME_CYCLE.length];
                Theme.SetScheme(next);
                Toast.Info("Theme", "Color scheme: " + next);
            } catch (err) {
                Toast.Error("Theme", errText(err));
            }
            try {
                if (titlebarItem && typeof titlebarItem.Refresh === "function") titlebarItem.Refresh();
            } catch {}
            fire();
        },
    });

    ctx.AddCommand({
        id: "open",
        title: PANEL_TITLE + ": Toggle panel",
        description: "Open or close the Moore Automata side panel",
        group: "View",
        section: "session",
        bind: "mod+alt+m",
        requiresSession: true,
        run: function () {
            let toggled;
            try {
                toggled = Layout.TogglePanel(PANEL_ID);
            } catch (err) {
                Toast.Error(PANEL_TITLE, errText(err));
                return;
            }
            if (typeof toggled === "boolean") panelOpen = toggled;
            else if (Layout && typeof Layout.IsPanelOpen === "function") panelOpen = Boolean(Layout.IsPanelOpen(PANEL_ID));
            else panelOpen = !panelOpen;
            if (!panelOpen) {
                autoRefreshEnabled = false;
                cancelAutoRefresh();
                fire();
                return;
            }
            if (!disposed) {
                refreshAll(false);
                if (activeView === "canvas" || activeView === "remote") ensureEmbed(activeView, false);
                startAutoRefresh();
            }
        },
    });

    function openPanel(panelKey) {
        try {
            Layout.OpenPanel(panelKey);
        } catch (err) {
            Toast.Error(PANEL_TITLE, errText(err));
        }
    }

    function statusPill(viewCtx) {
        return ui.pill({
            key: "ma-status-pill",
            text: debuggerOnline ? "Online" : "Offline",
            icon: "circle",
            tone: debuggerOnline ? "success" : "danger",
            label: "Debugger " + (debuggerOnline ? "online" : "offline"),
        });
    }

    function attachSelect(viewCtx) {
        const list = sortedHarnesses();
        const selectOptions = [{ value: "", label: attached ? "Detach" : "Attach…" }];
        for (const item of list) {
            const name = asText(item && item.name, "Unnamed harness");
            const prefix = item && item.supported ? "" : "Unsupported · ";
            const running = item && item.running ? " · running" : "";
            selectOptions.push({ value: asText(item && item.id, name), label: prefix + name + running });
        }
        return ui.select({
            key: "ma-attach-select",
            label: "Attach",
            placeholder: "Attach…",
            value: attached && attached.harnessId ? attached.harnessId : "",
            options: selectOptions,
            disabled: discoveryLoading && list.length === 0,
            onChange: viewCtx.Handler(function (event) {
                const next = event && typeof event.value === "string" ? event.value : "";
                attachTo(next);
            }),
        });
    }

    function summaryText() {
        const list = harnesses();
        const supported = list.filter(function (item) {
            return item && item.supported;
        }).length;
        const unsupported = list.length - supported;
        const running = list.filter(function (item) {
            return item && item.running;
        }).length;
        return list.length + " detected · " + supported + " supported · " + unsupported + " unsupported · " + running + " running";
    }

    function errorCard(viewCtx, message, showRetry, onRetry) {
        return ui.col({ key: "ma-error-card", w: "full", gap: 6, pad: 10, radius: 8, fill: "surface-1", border: "status-danger" }, [
            ui.text("Moore debugger is unavailable", { size: 13, weight: "semibold", color: "status-danger", role: "alert" }),
            ui.text(message, { size: 12, color: "text-base", wrap: true }),
            ui.text("Expected at " + debuggerUrl(), { size: 11, color: "text-weak", mono: true }),
            showRetry
                ? ui.row({ key: "ma-error-actions", gap: 6 }, [
                      ui.button({
                          text: "Retry",
                          icon: "refresh",
                          size: "small",
                          variant: "outline",
                          onPress: viewCtx.Handler(function () {
                              if (typeof onRetry === "function") onRetry();
                              else refreshAll("force");
                          }),
                      }),
                  ])
                : null,
        ]);
    }

    function harnessesBody(viewCtx) {
        const list = sortedHarnesses();
        const nodes = [];
        nodes.push(
            ui.row({ key: "ma-harness-tools", w: "full", gap: 8, align: "center" }, [
                ui.text(summaryText(), { size: 12, color: "text-weak", role: "status" }),
                ui.spacer(),
                ui.button({
                    text: discoveryLoading ? "Detecting…" : "Refresh detection",
                    icon: "refresh",
                    size: "small",
                    variant: "outline",
                    loading: discoveryLoading,
                    onPress: viewCtx.Handler(function () {
                        refreshAll("force");
                    }),
                }),
            ]),
        );
        nodes.push(
            ui.text("Detected TUIs, GUIs and engines across Windows, WSL, Docker and PATH. Red entries are unsupported agentic harnesses.", {
                size: 11,
                color: "text-weak",
                wrap: true,
            }),
        );
        if (discoveryError) nodes.push(errorCard(viewCtx, discoveryError, true));
        if (list.length === 0 && !discoveryLoading && !discoveryError) {
            nodes.push(ui.text("No agentic harnesses detected yet.", { size: 12, color: "text-weak" }));
        }
        for (const item of list) {
            const red = !item.supported;
            const isAttached = Boolean(attached && attached.harnessId === item.id);
            const nameColor = red ? "status-danger" : "text-strong";
            const kind = asText(item.kind, "tui").toUpperCase();
            const surfaces = asArray(item.surfaces).join(" · ") || "local";
            const capabilities = asArray(item.debugCapabilities);
            const capsInfo = item.capabilities && typeof item.capabilities === "object" ? item.capabilities : null;
            const capsFeatures = capsInfo && capsInfo.features && typeof capsInfo.features === "object" ? capsInfo.features : {};
            const capsLine = capsInfo
                ? capsInfo.supported
                    ? "Capabilities: " + asArray(capsInfo.coreObjects).length + " core objects · roles " + asArray(capsFeatures.roles).slice(0, 4).join(", ") + " · gates " + asArray(capsFeatures.gates).slice(0, 3).join(", ")
                    : "Capabilities: unavailable (no adapter)"
                : "";
            const rowChildren = [
                ui.icon(red ? "circle-exclamation" : "circle-check", { size: 14, tone: red ? "danger" : "success" }),
                ui.text(asText(item.name, item.id), { size: 13, weight: "semibold", color: nameColor }),
                ui.text(kind, { size: 10, color: "text-weaker", mono: true }),
            ];
            if (item.running) rowChildren.push(ui.pill({ text: "running", tone: "success", icon: "circle" }));
            rowChildren.push(ui.spacer());
            if (item.version) rowChildren.push(ui.text("v" + item.version, { size: 11, color: "text-weak" }));
            rowChildren.push(
                ui.button({
                    key: "ma-attach-btn-" + item.id,
                    text: red ? "Unsupported" : isAttached ? "Attached" : attachingId === item.id ? "Attaching…" : "Attach",
                    icon: red ? "circle-ban-sign" : "link",
                    size: "small",
                    variant: red ? "outline" : isAttached ? "primary" : "outline",
                    disabled: red || attachingId === item.id,
                    loading: attachingId === item.id,
                    onPress: viewCtx.Handler(function () {
                        attachTo(item.id);
                    }),
                }),
            );
            nodes.push(
                ui.col({ key: "ma-harness-" + item.id, w: "full", gap: 4, pad: 10, radius: 8, fill: "surface-1", border: red ? "status-danger" : "border-weak" }, [
                    ui.row({ key: "head", w: "full", gap: 6, align: "center" }, rowChildren),
                    ui.text(surfaces + (capabilities.length ? "  ·  " + capabilities.join(", ") : ""), {
                        size: 11,
                        color: red ? "status-danger" : "text-weak",
                        wrap: true,
                    }),
                    ui.text(red ? "Unsupported: " + asText(item.supportReason, "No adapter yet.") : asText(item.supportReason, ""), {
                        size: 11,
                        color: red ? "status-danger" : "text-weak",
                        wrap: true,
                    }),
                    capsLine ? ui.text(capsLine, { size: 11, color: red ? "status-danger" : "text-weak", wrap: true }) : null,
                ]),
            );
        }
        return ui.col({ key: "ma-harnesses-body", w: "full", gap: 8, grow: 1, scrollY: true, pad: 12 }, nodes);
    }

    function builderOptionsFor(key) {
        return builderOptions && Array.isArray(builderOptions[key]) ? builderOptions[key] : [];
    }

    function builderChoices(key, filterFn) {
        return builderOptionsFor(key)
            .filter(filterFn || function () { return true; })
            .map(function (choice) {
                return { value: choice.value, label: asText(choice.label, choice.value) };
            });
    }

    function builderDefinition() {
        const aut = builderAutomaton;
        const nameChoice = builder.name || (aut ? asText(aut.name, "") : "") || (builderOptionsFor("automatonNameCandidates")[0] || {}).value || "Structured Moore Machine";
        const states = aut && Array.isArray(aut.states)
            ? aut.states.map(function (s) {
                  return {
                      id: s.id,
                      kind: s.kind,
                      output: s.output,
                      label: s.label,
                      description: s.description,
                      breakpointTools: asArray(s.breakpointTools),
                  };
              })
            : [];
        const transitions = aut && Array.isArray(aut.transitions)
            ? aut.transitions.map(function (t) {
                  const out = { from: t.from, to: t.to, event: t.event };
                  if (t.guard) out.guard = t.guard;
                  if (t.action) out.action = t.action;
                  if (t.breakpoint) out.breakpoint = true;
                  return out;
              })
            : [];
        const def = { name: nameChoice, machineKind: builder.machineKind || "moore", states: states, transitions: transitions };
        if (aut && aut.initialState) def.initialState = aut.initialState;
        return def;
    }

    async function builderCompile(definition) {
        if (disposed || builderBusy) return;
        builderBusy = true;
        try {
            const res = await Http.FetchAsync({
                url: debuggerUrl() + "/api/automaton/compile-definition",
                method: "POST",
                json: definition,
                timeout: 15,
            });
            if (res && res.ok && res.json && res.json.ok) {
                if (res.json.automaton) builderAutomaton = res.json.automaton;
                Toast.Success(PANEL_TITLE, "Compiled " + (res.json.automaton ? res.json.automaton.name : definition.name));
                bumpBuilder();
            } else {
                const errors = res && res.json && Array.isArray(res.json.errors) ? res.json.errors.join("; ") : "";
                Toast.Error(PANEL_TITLE, (res && res.json && res.json.error ? res.json.error : "Compile failed") + (errors ? ": " + errors : ""));
            }
        } catch (err) {
            Toast.Error(PANEL_TITLE, errText(err));
        } finally {
            builderBusy = false;
        }
    }

    function builderAddState() {
        const def = builderDefinition();
        const existing = new Set(def.states.map(function (s) { return s.id; }));
        const unused = builderChoices("stateNameCandidates", function (choice) { return !existing.has(choice.value); });
        const candidate = builder.stateId && !existing.has(builder.stateId) ? builder.stateId : unused.length ? unused[0].value : "";
        if (!candidate) {
            Toast.Error(PANEL_TITLE, "Every enumerated state candidate is already used");
            return;
        }
        def.states.push({ id: candidate, kind: builder.kind || "normal", output: builder.output || "0", breakpointTools: [] });
        return builderCompile(def);
    }

    function builderAddTransition() {
        const def = builderDefinition();
        const stateIds = def.states.map(function (s) { return s.id; });
        const from = builder.from && stateIds.indexOf(builder.from) !== -1 ? builder.from : stateIds[0] || "";
        const to = builder.to && stateIds.indexOf(builder.to) !== -1 ? builder.to : stateIds[stateIds.length - 1] || "";
        if (!from || !to) {
            Toast.Error(PANEL_TITLE, "Add a state before adding a transition");
            return;
        }
        const transition = { from: from, to: to, event: builder.event || "advance" };
        if (builder.guard) transition.guard = builder.guard;
        if (builder.action) transition.action = builder.action;
        const normGuard = transition.guard || "";
        const isDuplicate = def.transitions.some(function (t) {
            return t.from === transition.from && t.to === transition.to && t.event === transition.event && (t.guard || "") === normGuard;
        });
        if (isDuplicate) {
            Toast.Error(PANEL_TITLE, "Transition " + from + " -> " + to + " on " + transition.event + (normGuard ? " [" + normGuard + "]" : "") + " already exists");
            return;
        }
        def.transitions.push(transition);
        return builderCompile(def);
    }

    function builderBody(viewCtx) {
        if (!debuggerOnline) return errorCard(viewCtx, "The Moore debugger is offline. Start it on " + debuggerUrl() + " and retry.", true);
        if (!builderOptions) {
            return ui.col({ key: "ma-builder-wait", w: "full", gap: 8, pad: 12 }, [
                ui.text("Enumerated authoring options are not loaded yet.", { size: 12, color: "text-weak" }),
                ui.button({ text: "Reload", icon: "reload", size: "small", variant: "outline", onPress: viewCtx.Handler(function () { refreshAll("force"); }) }),
            ]);
        }
        const aut = builderAutomaton;
        const existingIds = new Set(aut && Array.isArray(aut.states) ? aut.states.map(function (s) { return s.id; }) : []);
        const stateIds = aut && Array.isArray(aut.states) ? aut.states.map(function (s) { return s.id; }) : [];
        const stateIdOptions = stateIds.map(function (id) { return { value: id, label: id }; });
        const selectInput = function (key, label, value, choices, setter) {
            return ui.select({
                key: key,
                label: label,
                value: value,
                options: choices,
                onChange: viewCtx.Handler(function (event) {
                    const next = event && typeof event.value === "string" ? event.value : "";
                    setter(next);
                    bumpBuilder();
                }),
            });
        };
        const nodes = [];
        nodes.push(ui.text(aut ? "Active: " + asText(aut.name, "automaton") + " · " + stateIds.length + " states · " + asArray(aut.transitions).length + " transitions" : "No active automaton yet — add a state to create one.", { size: 12, color: "text-weak", wrap: true }));
        nodes.push(ui.row({ key: "ma-builder-machine", w: "full", gap: 8 }, [
            selectInput("ma-builder-name", "Automaton", builder.name || (aut ? asText(aut.name, "") : ""), builderChoices("automatonNameCandidates"), function (value) { builder.name = value; }),
            selectInput("ma-builder-kind", "Machine kind", builder.machineKind || "moore", builderChoices("machineKinds"), function (value) { builder.machineKind = value; }),
        ]));
        nodes.push(ui.text("Add state (prepopulated names, kinds, outputs)", { size: 11, color: "text-weaker" }));
        const stateCandidates = builderChoices("stateNameCandidates", function (choice) { return !existingIds.has(choice.value); });
        nodes.push(ui.col({ key: "ma-builder-state", w: "full", gap: 6, pad: 10, radius: 8, fill: "surface-1", border: "border-weak" }, [
            ui.row({ key: "fields", w: "full", gap: 8 }, [
                selectInput("ma-builder-state-id", "State", builder.stateId || (stateCandidates[0] ? stateCandidates[0].value : ""), stateCandidates, function (value) { builder.stateId = value; }),
                selectInput("ma-builder-state-kind", "Kind", builder.kind || "normal", builderChoices("stateKinds"), function (value) { builder.kind = value; }),
                selectInput("ma-builder-state-output", "Output", builder.output || "0", builderChoices("outputs"), function (value) { builder.output = value; }),
            ]),
            ui.button({ key: "ma-builder-add-state", text: "Add State", icon: "plus", size: "small", variant: "primary", disabled: stateCandidates.length === 0, onPress: viewCtx.Handler(function () { builderAddState(); }) }),
        ]));
        nodes.push(ui.text("Add transition (prepopulated states, events, guards, actions)", { size: 11, color: "text-weaker" }));
        nodes.push(ui.col({ key: "ma-builder-transition", w: "full", gap: 6, pad: 10, radius: 8, fill: "surface-1", border: "border-weak" }, [
            ui.row({ key: "fields-a", w: "full", gap: 8 }, [
                selectInput("ma-builder-from", "From", builder.from || stateIds[0] || "", stateIdOptions, function (value) { builder.from = value; }),
                selectInput("ma-builder-to", "To", builder.to || stateIds[stateIds.length - 1] || "", stateIdOptions, function (value) { builder.to = value; }),
                selectInput("ma-builder-event", "Event", builder.event || "advance", builderChoices("events"), function (value) { builder.event = value; }),
            ]),
            ui.row({ key: "fields-b", w: "full", gap: 8 }, [
                selectInput("ma-builder-guard", "Guard", builder.guard || "", [{ value: "", label: "No guard" }].concat(builderChoices("guards")), function (value) { builder.guard = value; }),
                selectInput("ma-builder-action", "Action", builder.action || "", [{ value: "", label: "No action" }].concat(builderChoices("transitionActions")), function (value) { builder.action = value; }),
                ui.button({ key: "ma-builder-add-transition", text: "Add Transition", icon: "plus", size: "small", variant: "primary", disabled: stateIds.length === 0, onPress: viewCtx.Handler(function () { builderAddTransition(); }) }),
            ]),
        ]));
        nodes.push(ui.text("Guided by " + asArray(builderOptions.coreObjectIds).length + " enumerated core objects. Selects only — no free-text inputs.", { size: 11, color: "text-weaker", wrap: true }));
        return ui.col({ key: "ma-builder-body", w: "full", gap: 8, grow: 1, scrollY: true, pad: 12 }, nodes);
    }

    function embedBody(viewCtx, kind) {
        const id = embeds[kind];
        if (id) {
            return ui.col({ key: "ma-embed-wrap-" + kind, w: "full", grow: 1, gap: 0 }, [
                ui.embed({ key: "ma-embed-" + kind, embed: id, grow: 1, w: "full", label: kind === "canvas" ? "Moore Automaton canvas" : "Moore Automata remote web" }),
            ]);
        }
        const message = embedError
            ? embedError
            : !debuggerOnline
              ? "The Moore debugger is offline. Start it on " + debuggerUrl() + " and retry."
              : "Starting " + (kind === "canvas" ? "Moore Automaton canvas" : "Moore Automata remote web") + "…";
        return ui.col({ key: "ma-embed-placeholder-" + kind, w: "full", grow: 1, gap: 10, pad: 12 }, [
            errorCard(viewCtx, message, true, function () {
                embedAttempted[kind] = false;
                reloadEmbed(kind);
                refreshAll("force");
            }),
        ]);
    }

    function renderPanel(viewCtx, props) {
        if (!disposed) {
            panelOpen = true;
            if (!discovery && !discoveryLoading && !discoveryAttempted) {
                task.spawn(function () {
                    refreshAll(false);
                });
            }
            if (activeView === "canvas" && !embeds.canvas && !embedBusy.canvas && !embedAttempted.canvas) {
                task.spawn(function () {
                    ensureEmbed("canvas", false);
                });
            }
            if (activeView === "remote" && !embeds.remote && !embedBusy.remote && !embedAttempted.remote) {
                task.spawn(function () {
                    ensureEmbed("remote", false);
                });
            }
            startAutoRefresh();
        }

        const version = [
            changed.Version(),
            activeView,
            discovery ? "1" : "0",
            discoveryLoading ? "1" : "0",
            discoveryError,
            attached && attached.harnessId ? attached.harnessId : "",
            attachingId,
            debuggerOnline ? "1" : "0",
            String(lastUpdated),
            embeds.canvas || "",
            embeds.remote || "",
            embedBusy.canvas ? "1" : "0",
            embedBusy.remote ? "1" : "0",
            embedError,
            builderOptions ? "1" : "0",
            builderAutomaton && builderAutomaton.automatonId ? builderAutomaton.automatonId : "",
            String(builderRev),
            String(remotePanels),
            viewCtx.dark ? "d" : "l",
            props && props.width ? String(props.width) : "",
        ].join(":");
        return viewCtx.Memo("moore-automata-panel", version, function () {
            try {
                return buildPanel(viewCtx, props);
            } catch (err) {
                return ui.col({ key: "ma-render-error", w: "full", pad: 12, gap: 6 }, [
                    ui.text("Moore Automata panel failed to render", { size: 13, weight: "semibold", color: "status-danger", role: "alert" }),
                    ui.text(errText(err), { size: 12, color: "text-base", wrap: true }),
                ]);
            }
        });
    }

    function buildPanel(viewCtx, props) {
        const list = sortedHarnesses();
        const tabsNode = ui.tabs({
            key: "ma-tabs",
            items: [
                { id: "canvas", label: "Graph", icon: "brain" },
                { id: "remote", label: "Full Shell", icon: "globe" },
                { id: "harnesses", label: "Harnesses", icon: "link", badge: String(list.length) },
                { id: "builder", label: "Spec & Builder", icon: "list" },
            ],
            value: activeView,
            variant: "underline",
            size: "small",
            w: "full",
            onChange: viewCtx.Handler(function (event) {
                const next = event && typeof event.value === "string" ? event.value : "";
                if (VIEW_IDS.indexOf(next) !== -1 && next !== activeView) {
                    activeView = next;
                    if (next === "canvas" || next === "remote") {
                        ensureEmbed(next, false);
                        if (embedDirty[next] && embeds[next]) {
                            embedDirty[next] = false;
                            task.spawn(function () {
                                return dispatchTheme(isDarkNow() ? "dark" : "light");
                            });
                        }
                    }
                    if (next === "harnesses") refreshAll(false);
                    if (next === "builder") {
                        if (!builderOptions || !builderAutomaton) task.spawn(loadBuilderData);
                        refreshAll(false);
                    }
                    fire();
                }
            }),
        });

        const header = ui.col({ key: "ma-header", w: "full", gap: 8, pad: 12, pb: 8 }, [
            ui.row({ key: "ma-top-row", w: "full", gap: 8, align: "center" }, [
                ui.col({ key: "ma-attach-wrap", w: 220, minW: 180, shrink: true }, [attachSelect(viewCtx)]),
                ui.spacer(),
                statusPill(viewCtx),
                ui.button({
                    key: "ma-reload",
                    text: "Reload",
                    icon: "reload",
                    size: "small",
                    variant: "outline",
                    disabled: discoveryLoading,
                    onPress: viewCtx.Handler(function () {
                        refreshAll("force");
                        if (activeView === "canvas") reloadEmbed("canvas");
                        else if (activeView === "remote") reloadEmbed("remote");
                    }),
                }),
                ui.button({
                    key: "ma-open-external",
                    text: "Open in new tab",
                    icon: "square-arrow-top-right",
                    size: "small",
                    variant: "outline",
                    onPress: viewCtx.Handler(function () {
                        try {
                            const themeParam = "&theme=" + (isDarkNow() ? "dark" : "light");
                            System.OpenExternal(
                                activeView === "canvas"
                                    ? debuggerUrl() + MAIN_GRAPH_SLOT_QUERY + themeParam
                                    : debuggerUrl() + "/?panels=" + String(remotePanels) + themeParam,
                            );
                        } catch (err) {
                            Toast.Error(PANEL_TITLE, errText(err));
                        }
                    }),
                }),
            ]),
            ui.row({ key: "ma-title-row", w: "full", gap: 8, align: "center" }, [
                ui.icon("brain", { size: 16, color: "text-strong" }),
                ui.text(PANEL_TITLE, { size: 14, weight: "semibold", color: "text-strong" }),
                ui.text(summaryText(), { size: 11, color: "text-weak", role: "status" }),
                attached
                    ? ui.pill({
                          text: "Attached: " + asText(attached.name, attached.harnessId),
                          tone: attached.supported ? "success" : "danger",
                          icon: "link",
                      })
                    : null,
            ]),
            ui.text("Zero chat · Main OpenCode chat space hosts Moore Graph (" + MAIN_GRAPH_SLOT_QUERY + " or " + FULL_GRAPH_QUERY + ") · Side Panel: " + SIDE_PANEL_SECTIONS.join(" · "), {
                size: 10,
                color: "text-weaker",
                wrap: true,
            }),
            ui.row({ key: "ma-section-row", w: "full", gap: 6, align: "center" }, [
                ui.text("Side Panel", { size: 10, color: "text-weaker" }),
                ui.button({ text: "Review", icon: "review", size: "small", variant: "ghost", onPress: viewCtx.Handler(function () { openPanel(REVIEW_PANEL); }) }),
                ui.button({ text: "Orchestrators", icon: "bullet-list", size: "small", variant: "ghost", onPress: viewCtx.Handler(function () { openPanel(ORCHESTRATORS_PANEL); }) }),
                ui.button({ text: "Terminal", icon: "terminal", size: "small", variant: "ghost", onPress: viewCtx.Handler(function () { openPanel(TERMINAL_PANEL); }) }),
                ui.button({
                    key: "ma-popout-graph",
                    text: "Pop-out Graph",
                    icon: "square-arrow-top-right",
                    size: "small",
                    variant: "ghost",
                    onPress: viewCtx.Handler(function () {
                        try {
                            System.OpenExternal(fullGraphUrl());
                        } catch (err) {
                            Toast.Error(PANEL_TITLE, errText(err));
                        }
                    }),
                }),
                ui.spacer(),
                ui.text("Layout", { size: 10, color: "text-weaker" }),
                ui.button({
                    key: "ma-panels-1",
                    text: "1-Panel",
                    size: "small",
                    variant: remotePanels === 1 ? "primary" : "outline",
                    onPress: viewCtx.Handler(function () {
                        remotePanels = 1;
                        if (embeds.remote) reloadEmbed("remote");
                        fire();
                    }),
                }),
                ui.button({
                    key: "ma-panels-2",
                    text: "2-Panel",
                    size: "small",
                    variant: remotePanels === 2 ? "primary" : "outline",
                    onPress: viewCtx.Handler(function () {
                        remotePanels = 2;
                        if (embeds.remote) reloadEmbed("remote");
                        fire();
                    }),
                }),
            ]),
            ui.col({ key: "ma-tabs-wrap", w: "full" }, [tabsNode]),
        ]);

        let bodyNode;
        if (activeView === "harnesses") bodyNode = harnessesBody(viewCtx);
        else if (activeView === "builder") bodyNode = builderBody(viewCtx);
        else if (activeView === "remote") bodyNode = embedBody(viewCtx, "remote");
        else bodyNode = embedBody(viewCtx, "canvas");

        return ui.col({ key: "ma-root", w: "full", grow: 1, gap: 0, fill: "bg-base" }, [
            header,
            ui.col({ key: "ma-body", w: "full", grow: 1, gap: 0 }, [bodyNode]),
        ]);
    }

    ctx.AddPanel({
        id: PANEL_ID,
        title: PANEL_TITLE,
        description: PANEL_DESCRIPTION,
        icon: "brain",
        order: 5,
        launcher: true,
        mobile: { title: PANEL_TITLE, order: 26, kind: "menu", icon: "brain" },
        onFocus: function (panelProps) {
            if (disposed) return;
            panelOpen = true;
            refreshAll(false);
            if (activeView === "canvas" || activeView === "remote") ensureEmbed(activeView, false);
            startAutoRefresh();
        },
        render: renderPanel,
    });
});
