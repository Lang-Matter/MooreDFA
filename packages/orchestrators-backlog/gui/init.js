// Orchestrators & Backlog: native OpenCode Desktop (Rune) side panel.
// Renders the loopback panel service data from `gui-bridge.json` with four tabs:
// Agents, Backlog, Review Policy, and Stalled.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const bridgeMod = require("./bridge");
const fmt = require("./format");

const PANEL_ID = "main";
const PANEL_TITLE = "Orchestrators & Backlog";
const PANEL_DESCRIPTION = "Orchestrator hierarchy, backlog, review policy, and stalled agents";
const TABS = ["agents", "backlog", "review-policy", "stalled"];
// Bounded cooperative auto-refresh interval (contract 1.22 `task.delay`).
const AUTO_REFRESH_SECONDS = 15;
const MAX_DEPTH_CUE = 16;

function asObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function str(value) {
    return typeof value === "string" ? value : "";
}

function num(value, fallback) {
    return typeof value === "number" && isFinite(value) ? value : typeof fallback === "number" ? fallback : 0;
}

function errMessage(err) {
    if (!err) return "Unknown error";
    if (typeof err.message === "string" && err.message !== "") return err.message;
    return String(err);
}

module.exports = plugin.defineWindow((ctx) => {
    const App = ctx.GetService("App");
    const Http = ctx.GetService("Http");
    const System = ctx.GetService("System");
    const Layout = ctx.GetService("Layout");
    const Sessions = ctx.GetService("Sessions");
    const changed = ctx.CreateSignal();

    let disposed = false;
    let seq = 0;
    let activeTab = "agents";
    let reviewTabActivated = false;
    let bridge = null;
    let bridgeLoaded = false;
    let fallbackSession = null;
    let autoRefreshEnabled = false;
    let autoRefreshHandle = null;
    let windowFocused = true;
    let windowVisible = true;
    const signalConnections = [];

    const state = {
        sessionId: null,
        loading: false,
        fetched: false,
        panel: null,
        review: null,
        error: null,
        reviewError: null,
        updatedAt: null,
        selectedNodeId: null,
        selectedBacklogId: null,
        selectedScopeId: null,
    };

    function fire() {
        if (!disposed) changed.Fire();
    }

    function routedId() {
        const session = Sessions.Routed();
        return session && typeof session.id === "string" ? session.id : "";
    }

    function scheduleRefresh(sessionId, options) {
        if (disposed) return;
        const sid = str(sessionId) || routedId();
        if (!sid) return;
        const opts = options || {};
        task.spawn(function () {
            return refresh(sid, opts);
        });
    }

    function currentSessionId() {
        return state.sessionId || routedId();
    }

    function connectSignal(signal, handler) {
        if (!signal || typeof signal.Connect !== "function") return;
        try {
            const connection = signal.Connect(handler);
            if (connection && typeof connection.Disconnect === "function") signalConnections.push(connection);
        } catch {
            // Optional host signal: ignore when unavailable.
        }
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
        } catch {
            // Task handle already completed.
        }
    }

    function autoRefreshTick() {
        autoRefreshHandle = null;
        if (disposed || !autoRefreshEnabled) return;
        const sid = currentSessionId();
        if (sid && !state.loading && windowFocused && windowVisible) scheduleRefresh(sid, { auto: true });
        scheduleAutoRefresh();
    }

    function scheduleAutoRefresh() {
        if (disposed || !autoRefreshEnabled || autoRefreshHandle != null) return;
        if (typeof task === "undefined" || !task || typeof task.delay !== "function") return;
        try {
            autoRefreshHandle = task.delay(AUTO_REFRESH_SECONDS, autoRefreshTick);
        } catch {
            autoRefreshHandle = null;
        }
    }

    function enableAutoRefresh() {
        if (disposed) return;
        autoRefreshEnabled = true;
        scheduleAutoRefresh();
    }

    async function refresh(sessionId, options) {
        if (disposed || !sessionId) return;
        const opts = options || {};
        const auto = opts.auto === true;
        const mySeq = ++seq;
        const sessionChanged = state.sessionId !== sessionId;
        state.sessionId = sessionId;
        state.loading = true;
        state.fetched = true;
        state.error = null;
        if (sessionChanged) {
            state.panel = null;
            state.review = null;
            state.reviewError = null;
            state.updatedAt = null;
            state.selectedNodeId = null;
            state.selectedBacklogId = null;
            state.selectedScopeId = null;
            reviewTabActivated = false;
        }
        fallbackSession = null;
        fire();

        let currentBridge = null;
        try {
            currentBridge = await bridgeMod.readBridge(App);
        } catch {
            currentBridge = null;
        }
        bridge = currentBridge;
        bridgeLoaded = true;
        if (disposed || mySeq !== seq) return;
        if (!bridge) {
            state.loading = false;
            state.panel = null;
            state.review = null;
            state.reviewError = null;
            state.updatedAt = null;
            state.error = null;
            fire();
            return;
        }

        let panelOk = false;
        try {
            const panelCall = await bridgeMod.callToolWithRetry(
                Http,
                App,
                bridge,
                "open_orchestrator_panel",
                { sessionId: sessionId, defaultTab: "orchestrators" }
            );
            if (disposed || mySeq !== seq) return;
            if (panelCall.bridge) bridge = panelCall.bridge;
            const panelResult = bridgeMod.interpretToolResponse(panelCall.response);
            if (panelResult.ok) {
                state.panel = panelResult.data;
                state.error = null;
                panelOk = true;
            } else {
                state.error = panelResult.error;
                if (state.sessionId !== sessionId) state.panel = null;
            }
        } catch (err) {
            if (disposed || mySeq !== seq) return;
            state.error = errMessage(err);
        }

        // Review settings are fetched lazily: on manual refresh, session change, when null/errored, or while the
        // Review Policy tab is active. Auto-refresh ticks on other tabs only re-fetch the panel payload.
        const reviewNeeded = !auto || activeTab === "review-policy" || state.review == null;
        let reviewOk = false;
        if (reviewNeeded) {
            try {
                const reviewCall = await bridgeMod.callToolWithRetry(
                    Http,
                    App,
                    bridge,
                    "app_get_review_settings",
                    { sessionId: sessionId }
                );
                if (disposed || mySeq !== seq) return;
                if (reviewCall.bridge) bridge = reviewCall.bridge;
                const reviewResult = bridgeMod.interpretToolResponse(reviewCall.response);
                if (reviewResult.ok) {
                    state.review = reviewResult.data;
                    state.reviewError = null;
                    reviewOk = true;
                } else {
                    state.reviewError = reviewResult.error;
                    if (state.sessionId !== sessionId) state.review = null;
                }
            } catch (err) {
                if (disposed || mySeq !== seq) return;
                state.reviewError = errMessage(err);
            }
        }

        if (disposed || mySeq !== seq) return;
        if (panelOk || reviewOk) {
            try {
                state.updatedAt = System.Now();
            } catch {
                state.updatedAt = Date.now();
            }
        }
        state.loading = false;
        fire();
    }

    ctx.Disposing.Connect(function () {
        disposed = true;
        autoRefreshEnabled = false;
        cancelAutoRefresh();
        while (signalConnections.length > 0) {
            const connection = signalConnections.pop();
            try {
                if (connection && typeof connection.Disconnect === "function") connection.Disconnect();
            } catch {
                // Connection already gone.
            }
        }
    });

    connectSignal(Sessions && Sessions.RoutedChanged, function () {
        const sid = routedId();
        if (!sid) return;
        if (state.fetched || state.sessionId) {
            scheduleRefresh(sid);
            enableAutoRefresh();
        }
    });

    // Contract 1.22 window focus signal (optional: guarded for hosts/mocks without it).
    connectSignal(ctx.FocusChanged, function (focused) {
        windowFocused = focused !== false;
        if (!windowFocused || disposed) return;
        const sid = currentSessionId();
        if (!sid) return;
        scheduleRefresh(sid);
        enableAutoRefresh();
    });

    // Window visibility signal (App.VisibilityChanged in contract 1.22; Window service alias guarded).
    function onVisibilityChanged(visible) {
        windowVisible = visible !== false;
        if (!windowVisible || disposed) return;
        const sid = currentSessionId();
        if (!sid) return;
        scheduleRefresh(sid);
        enableAutoRefresh();
    }
    if (App && App.VisibilityChanged) connectSignal(App.VisibilityChanged, onVisibilityChanged);
    try {
        const WindowService = ctx.GetService("Window");
        if (WindowService && WindowService.VisibilityChanged) {
            connectSignal(WindowService.VisibilityChanged, onVisibilityChanged);
        }
    } catch {
        // The Window service alias is optional.
    }

    ctx.AddCommand({
        id: "open",
        title: PANEL_TITLE + ": Toggle panel",
        description: "Open or close the native Orchestrators & Backlog side panel",
        group: "View",
        section: "session",
        slash: { name: "backlog" },
        requiresSession: true,
        run() {
            Layout.TogglePanel(PANEL_ID);
            const sid = routedId();
            if (sid) scheduleRefresh(sid);
            enableAutoRefresh();
        },
    });

    // ---------- render helpers ----------

    function safeDataDir() {
        try {
            return str(App.PluginDataDir());
        } catch {
            return "";
        }
    }

    function statusText() {
        const refreshed = state.updatedAt != null ? "Updated " + fmt.formatLocalTime(state.updatedAt) : "";
        const auto = autoRefreshEnabled ? (refreshed ? " · auto-refresh " + AUTO_REFRESH_SECONDS + "s" : "") : "";
        if (state.loading) {
            return refreshed ? "Refreshing... · " + refreshed : "Refreshing...";
        }
        if (!bridgeLoaded) return "Loading...";
        if (!bridge) return "Offline";
        if (state.error) return refreshed ? "Error · " + refreshed : "Error";
        if (refreshed) return refreshed + auto;
        return "Idle";
    }

    function messageCard(text, color, key, role) {
        const textProps = { size: 12, color: color || "text-base", wrap: true };
        if (role) textProps.role = role;
        return ui.col(
            {
                key: key || "message-card",
                w: "full",
                pad: 10,
                radius: 8,
                fill: "surface-1",
                border: "border-weak",
            },
            [ui.text(text, textProps)]
        );
    }

    function errorCard(view, sid, message) {
        return ui.col(
            {
                key: "error-card",
                w: "full",
                gap: 6,
                pad: 10,
                radius: 8,
                fill: "surface-1",
                border: "status-danger",
            },
            [
                ui.row({ gap: 6, align: "center" }, [
                    ui.icon("warning", { size: 14, color: "status-danger" }),
                    ui.text("Panel bridge request failed", {
                        size: 12,
                        weight: "semibold",
                        color: "text-strong",
                        role: "alert",
                    }),
                ]),
                ui.text(message, { size: 12, color: "text-base", wrap: true, selectable: true, role: "alert" }),
                ui.row({ gap: 6 }, [
                    ui.button({
                        key: "retry-button",
                        text: "Retry",
                        icon: "refresh",
                        size: "small",
                        variant: "outline",
                        onPress: view.Handler(function () {
                            scheduleRefresh(sid);
                        }),
                    }),
                ]),
            ]
        );
    }

    function offlineCard() {
        const dir = safeDataDir();
        const location = dir ? " (" + dir + ")" : "";
        return ui.col(
            {
                key: "offline-card",
                w: "full",
                gap: 6,
                pad: 10,
                radius: 8,
                fill: "surface-1",
                border: "border-weak",
            },
            [
                ui.row({ gap: 6, align: "center" }, [
                    ui.icon("warning", { size: 14, color: "status-warning" }),
                    ui.text("Panel bridge unavailable", {
                        size: 13,
                        weight: "semibold",
                        color: "text-strong",
                    }),
                ]),
                ui.text(
                    "The local panel service is not reachable. Start the orchestrator-backlog panel service, confirm gui-bridge.json is present in the plugin data dir" +
                        location +
                        ", and restart OpenCode.",
                    { size: 12, color: "text-base", wrap: true }
                ),
            ]
        );
    }

    function metricRow(items, key) {
        return ui.row(
            { key: key || "metrics", w: "full", gap: 6, wrap: true },
            items.map(function (item, index) {
                const value = num(item[1], 0);
                return ui.col(
                    {
                        key: "metric-" + index,
                        gap: 1,
                        px: 8,
                        py: 6,
                        radius: 6,
                        fill: "surface-1",
                        border: "border-weak",
                        minW: 68,
                    },
                    [
                        ui.metric({
                            value: value,
                            text: String(value),
                            size: 15,
                            weight: "semibold",
                            color: "text-strong",
                        }),
                        ui.text(item[0], { size: 10, color: "text-weak" }),
                    ]
                );
            })
        );
    }

    function fieldRow(key, label, value, opts) {
        const o = opts || {};
        return ui.row({ key: key, w: "full", gap: 8, align: "start" }, [
            ui.text(label, { size: 11, color: "text-weak", w: 104, shrink: false }),
            ui.text(value, {
                size: 12,
                color: "text-base",
                grow: 1,
                shrink: true,
                minW: 0,
                mono: o.mono === true,
                selectable: o.selectable === true,
                wrap: true,
            }),
        ]);
    }

    function detailCard(key, title, rows) {
        return ui.col(
            {
                key: key,
                w: "full",
                gap: 4,
                pad: 10,
                radius: 8,
                fill: "surface-1",
                border: "border-weak",
            },
            [ui.text(title, { size: 11, weight: "semibold", color: "text-weak" })].concat(rows)
        );
    }

    function treeNodeMap(panel) {
        const map = {};
        const rows = fmt.flattenTree(panel && panel.tree ? panel.tree.root : null);
        for (const item of rows) {
            const id = str(item.node.conversationId);
            if (id && !map[id]) map[id] = item.node;
        }
        return map;
    }

    function rowId(item, index) {
        return str(item.node.conversationId) || "idx-" + index;
    }

    // Flatten the tree once per render and precompute row/node lookups so views avoid
    // repeated flattening and O(n^2) indexOf scans.
    function buildRenderContext(panel) {
        const rows = fmt.flattenTree(panel && panel.tree ? panel.tree.root : null);
        const rowIndexById = new Map();
        const rowIndexByItem = new Map();
        const nodeById = {};
        for (let i = 0; i < rows.length; i++) {
            const item = rows[i];
            rowIndexByItem.set(item, i);
            const id = rowId(item, i);
            if (!rowIndexById.has(id)) rowIndexById.set(id, i);
            const nodeId = str(item.node && item.node.conversationId);
            if (nodeId && !nodeById[nodeId]) nodeById[nodeId] = item.node;
        }
        const groups =
            typeof fmt.partitionAgents === "function"
                ? fmt.partitionAgents(rows)
                : {
                      active: rows.filter(function (item) {
                          return typeof fmt.isActiveNode === "function"
                              ? fmt.isActiveNode(item.node)
                              : str(item.node.liveStatus) === "running" || str(item.node.status) === "running";
                      }),
                      idle: rows.filter(function (item) {
                          return !(typeof fmt.isActiveNode === "function"
                              ? fmt.isActiveNode(item.node)
                              : str(item.node.liveStatus) === "running" || str(item.node.status) === "running");
                      }),
                  };
        return {
            rows: rows,
            rowIndexById: rowIndexById,
            rowIndexByItem: rowIndexByItem,
            nodeById: nodeById,
            groups: groups,
        };
    }

    // ---------- Agents view ----------

    function nodeDetailCard(panel, node) {
        const id = str(node.conversationId);
        const rows = [];
        rows.push(fieldRow("role", "Role", str(node.role) || str(node.typeName) || "—"));
        rows.push(fieldRow("conversation", "Conversation ID", id || "—", { mono: true, selectable: true }));
        rows.push(
            fieldRow(
                "kind",
                "Kind / Type",
                (str(node.kind) || "—") + " / " + (str(node.typeName) || "—")
            )
        );
        const statusBits = [str(node.status) || "—", "live: " + (str(node.liveStatus) || "—")];
        if (node.statusSource) statusBits.push("source: " + str(node.statusSource));
        rows.push(fieldRow("status", "Status", statusBits.join(" · ")));
        if (node.resolvedModel) rows.push(fieldRow("model", "Model", str(node.resolvedModel)));
        if (node.createdAt != null) rows.push(fieldRow("created", "Created", fmt.formatTimestamp(node.createdAt)));
        if (node.lastSeenAt != null) {
            rows.push(fieldRow("lastSeen", "Last seen", fmt.formatTimestamp(node.lastSeenAt)));
        }
        const flags = [];
        if (node.omaProof) flags.push("OMA proof");
        if (node.hasKillProof) flags.push("kill proof");
        if (node.hasInvocationProof) flags.push("invocation proof");
        if (num(node.warningCount, 0) > 0) flags.push(num(node.warningCount, 0) + " warning(s)");
        if (Array.isArray(node.warningCodes) && node.warningCodes.length > 0) {
            flags.push(node.warningCodes.join(", "));
        }
        if (node.lineCount != null) flags.push(num(node.lineCount, 0) + " lines");
        rows.push(fieldRow("proof", "Proof / warnings", flags.length > 0 ? flags.join(" · ") : "none"));

        const stallMap = asObject(panel.stallSummary && panel.stallSummary.stalledByNodeId);
        const stall = id && stallMap[id] ? asObject(stallMap[id]) : null;
        if (stall) {
            const codes = asArray(stall.codes);
            rows.push(
                fieldRow(
                    "stall",
                    "Stall",
                    (str(stall.headline) || "Stalled") + (codes.length > 0 ? " (" + codes.join(", ") + ")" : "")
                )
            );
        }
        const reviewMap = asObject(panel.reviewSummaryByScopeId);
        const review = id && reviewMap[id] ? asObject(reviewMap[id]) : null;
        if (review) rows.push(fieldRow("review", "Review summary", fmt.reviewSummaryLine(review)));
        if (node.excerptPreview) rows.push(fieldRow("excerpt", "Excerpt", String(node.excerptPreview)));
        if (node.transcriptUri) {
            rows.push(fieldRow("transcript", "Transcript", str(node.transcriptUri), { mono: true, selectable: true }));
        }
        return detailCard("node-detail", "Selected node", rows);
    }

    function shortLabelsFor(rows) {
        const ids = rows.map(function (item) {
            return str(item.node && item.node.conversationId);
        });
        if (typeof fmt.distinctShortIds === "function") return fmt.distinctShortIds(ids);
        return ids.map(function (id) {
            return fmt.shortId(id);
        });
    }

    // Explicit depth cue text: a gutter connector glyph plus indentation spaces
    // so the nested root -> L1 -> L2 -> L3 -> L4 chain is legible at a glance.
    function depthGutterText(depth) {
        const d = typeof depth === "number" && isFinite(depth) && depth > 0 ? Math.min(Math.floor(depth), MAX_DEPTH_CUE) : 0;
        if (d === 0) return "●";
        return "  ".repeat(d - 1) + "└─ ";
    }

    function depthCueNode(depth, id) {
        const d = typeof depth === "number" && isFinite(depth) && depth > 0 ? Math.min(Math.floor(depth), MAX_DEPTH_CUE) : 0;
        const cue =
            typeof fmt.depthCue === "function" && d > 0 ? fmt.depthCue(d) : depthGutterText(d);
        // Grow the gutter with depth so the connector glyph/indentation is never clipped at L4+.
        const gutterWidth = Math.min(140, 18 + Math.max(0, d - 1) * 8 + 24);
        return ui.col(
            {
                key: "depth-gutter-" + id,
                w: gutterWidth,
                shrink: false,
                gap: 0,
                align: "start",
            },
            [
                ui.text(cue || "●", {
                    key: "depth-connector-" + id,
                    size: 11,
                    color: d > 0 ? "text-weak" : "text-strong",
                    mono: true,
                    shrink: false,
                }),
                ui.text(d === 0 ? "L0" : "L" + d, {
                    key: "depth-indent-" + id,
                    size: 10,
                    color: "text-weak",
                    shrink: false,
                }),
            ]
        );
    }

    function sectionHeader(key, title, count, subtitle, variant) {
        return ui.row(
            { key: key, w: "full", gap: 6, align: "center", wrap: true, py: 2 },
            [
                ui.badge({ key: key + "-count", text: String(count), variant: variant || "neutral" }),
                ui.text(title, { key: key + "-title", size: 12, weight: "semibold", color: "text-strong" }),
                ui.text(subtitle, {
                    key: key + "-subtitle",
                    size: 11,
                    color: "text-weak",
                    grow: 1,
                    shrink: true,
                    minW: 0,
                    wrap: true,
                }),
            ]
        );
    }

    function agentRow(view, item, index, label, labelsById) {
        const node = item.node;
        const id = rowId(item, index);
        const depth = num(item.depth, 0);
        const live = str(node.liveStatus) || str(node.status) || "unknown";
        const selected = state.selectedNodeId === id;
        const parentId = str(node.parentConversationId);
        const parentLabel = parentId ? labelsById[parentId] || fmt.shortId(parentId) : "";
        const metaParts = [
            str(node.kind) || "node",
            str(node.typeName) || str(node.role) || "—",
            label || fmt.shortId(id),
        ];
        if (depth > 0) {
            metaParts.push("depth " + depth);
            if (parentLabel) metaParts.push("parent " + parentLabel);
        } else {
            metaParts.push("root");
        }
        return ui.row(
            {
                key: "node-" + id,
                w: "full",
                gap: 8,
                align: "center",
                pl: 8,
                pr: 8,
                py: 6,
                radius: 6,
                fill: "surface-1",
                border: selected ? "accent" : "border-weak",
                hover: "surface-hover",
                hoverTransition: "instant",
                focusable: true,
                selected: selected,
                role: "button",
                label:
                    fmt.nodeTitle(node) +
                    " — " +
                    (depth === 0 ? "root" : "depth " + depth + " " + label) +
                    " — " +
                    (fmt.titleCase(live) || "Unknown") +
                    (selected ? " — selected" : ""),
                onPress: view.Handler(function () {
                    state.selectedNodeId = id;
                    fire();
                }),
            },
            [
                depthCueNode(depth, id),
                ui.badge({
                    key: "depth-level-" + id,
                    text: depth === 0 ? "Root" : "Depth L" + depth,
                    variant: depth === 0 ? "neutral" : "subtle",
                }),
                ui.badge({
                    key: "status-" + id,
                    text: fmt.titleCase(live) || "Unknown",
                    variant: fmt.liveStatusVariant(live),
                }),
                ui.col({ gap: 1, grow: 1, shrink: true, minW: 0 }, [
                    ui.text(fmt.nodeTitle(node), {
                        size: 13,
                        weight: "medium",
                        color: "text-strong",
                        truncate: true,
                    }),
                    ui.text(metaParts.join(" · "), {
                        key: "node-meta-" + id,
                        size: 11,
                        color: "text-weak",
                        truncate: true,
                    }),
                ]),
            ]
        );
    }

    function agentsView(view, panel, renderCtx, stats) {
        const rows = renderCtx.rows;
        const labels = shortLabelsFor(rows);
        const labelsById = {};
        for (let i = 0; i < rows.length; i++) {
            const id = rowId(rows[i], i);
            if (id && labels[i]) labelsById[id] = labels[i];
        }
        const groups = renderCtx.groups;
        const activeRows = groups.active;
        const idleRows = groups.idle;
        const activeCount = activeRows.length;
        const idleHistoryCount = idleRows.length;
        const out = [
            metricRow(
                [
                    ["Active", activeCount],
                    ["Idle history", idleHistoryCount],
                    ["Killed", num(stats.killedCount, 0)],
                    ["Total nodes", rows.length],
                    ["Max depth", num(stats.maxDepthReached, 0)],
                    ["Backlog", num(panel.backlogCount, asArray(panel.backlogItems).length)],
                    ["Stalled", num(panel.stallSummary && panel.stallSummary.stalledCount, 0)],
                ],
                "agent-metrics"
            ),
        ];
        if (rows.length === 0) {
            out.push(messageCard("No orchestrator tree for this session.", "text-weak"));
            return out;
        }

        // Active (running now) is shown separately from Idle history so panel
        // totals never look like the number of currently running subagents.
        out.push(sectionHeader("agents-active-header", "Active", activeCount, "running now", "success"));
        if (activeRows.length === 0) {
            out.push(messageCard("No active subagents are running right now.", "text-weak", "active-empty"));
        } else {
            for (const item of activeRows) {
                const index = renderCtx.rowIndexByItem.get(item);
                const safeIndex = index !== undefined ? index : 0;
                out.push(agentRow(view, item, safeIndex, labels[safeIndex], labelsById));
            }
        }

        out.push(
            sectionHeader(
                "agents-idle-header",
                "Idle history",
                idleHistoryCount,
                "finished or older subagents — not running now",
                "neutral"
            )
        );
        if (idleRows.length === 0) {
            out.push(messageCard("No idle history for this session.", "text-weak", "idle-empty"));
        } else {
            for (const item of idleRows) {
                const index = renderCtx.rowIndexByItem.get(item);
                const safeIndex = index !== undefined ? index : 0;
                out.push(agentRow(view, item, safeIndex, labels[safeIndex], labelsById));
            }
        }

        const selectedIndex =
            state.selectedNodeId != null && renderCtx.rowIndexById.has(state.selectedNodeId)
                ? renderCtx.rowIndexById.get(state.selectedNodeId)
                : -1;
        if (selectedIndex >= 0) out.push(nodeDetailCard(panel, rows[selectedIndex].node));
        return out;
    }

    // ---------- Backlog view ----------

    function backlogDetailCard(item) {
        const rows = [];
        rows.push(fieldRow("title", "Title", str(item.title) || "(untitled)"));
        rows.push(fieldRow("id", "ID", str(item.id) || "—", { mono: true, selectable: true }));
        rows.push(fieldRow("kind", "Kind", str(item.kind) || "—"));
        rows.push(fieldRow("status", "Status", str(item.status) || "—"));
        const tags = asArray(item.tags);
        rows.push(fieldRow("tags", "Tags", tags.length > 0 ? tags.join(", ") : "none"));
        rows.push(fieldRow("order", "Order", item.order != null ? String(item.order) : "—"));
        rows.push(
            fieldRow(
                "dispatch",
                "Dispatch",
                (str(item.dispatchMode) || "existing") + " · " + fmt.recipientLabel(item.recipient)
            )
        );
        if (item.createdAt != null) rows.push(fieldRow("createdAt", "Created", fmt.formatTimestamp(item.createdAt)));
        if (item.updatedAt != null) rows.push(fieldRow("updatedAt", "Updated", fmt.formatTimestamp(item.updatedAt)));
        rows.push(fieldRow("body", "Body", str(item.body) || "(empty)", { selectable: true }));
        return detailCard("backlog-detail", "Selected backlog item", rows);
    }

    function backlogView(view, panel) {
        const items = asArray(panel.backlogItems);
        const tags = [];
        for (const item of items) {
            for (const tag of asArray(item && item.tags)) {
                if (typeof tag === "string" && tag !== "" && tags.indexOf(tag) === -1) tags.push(tag);
            }
        }
        const out = [
            ui.row(
                { key: "backlog-header", w: "full", gap: 6, align: "center", wrap: true },
                [
                    ui.text(items.length + " item" + (items.length === 1 ? "" : "s"), {
                        size: 12,
                        weight: "medium",
                        color: "text-weak",
                    }),
                ].concat(
                    tags.slice(0, 24).map(function (tag) {
                        return ui.badge({ key: "tag-" + tag, text: tag, variant: "subtle" });
                    })
                )
            ),
        ];
        if (items.length === 0) {
            out.push(messageCard("No backlog items.", "text-weak"));
            return out;
        }
        for (let i = 0; i < items.length; i++) {
            const item = asObject(items[i]);
            const id = str(item.id) || "idx-" + i;
            const selected = state.selectedBacklogId === id;
            const status = str(item.status) || "draft";
            out.push(
                ui.row(
                    {
                        key: "backlog-" + id,
                        w: "full",
                        gap: 8,
                        align: "center",
                        px: 8,
                        py: 6,
                        radius: 6,
                        fill: "surface-1",
                        border: selected ? "accent" : "border-weak",
                        hover: "surface-hover",
                        hoverTransition: "instant",
                        focusable: true,
                        selected: selected,
                        role: "button",
                        label:
                            (str(item.title) || id) +
                            " — " +
                            (fmt.titleCase(status) || "Draft") +
                            (selected ? " — selected" : ""),
                        onPress: view.Handler(function () {
                            state.selectedBacklogId = id;
                            fire();
                        }),
                    },
                    [
                        ui.badge({
                            text: fmt.titleCase(str(item.kind) || "note"),
                            variant: str(item.kind) === "prompt" ? "accent" : "subtle",
                        }),
                        ui.badge({ text: fmt.titleCase(status), variant: fmt.backlogStatusVariant(status) }),
                        ui.col({ gap: 1, grow: 1, shrink: true, minW: 0 }, [
                            ui.text(str(item.title) || "(untitled)", {
                                size: 13,
                                weight: "medium",
                                color: "text-strong",
                                truncate: true,
                            }),
                            ui.text(
                                (str(item.dispatchMode) || "existing") + " · " + fmt.recipientLabel(item.recipient),
                                { size: 11, color: "text-weak", truncate: true }
                            ),
                        ]),
                    ]
                )
            );
        }
        const selectedItem = items.find(function (raw, index) {
            return (str(raw && raw.id) || "idx-" + index) === state.selectedBacklogId;
        });
        if (selectedItem) out.push(backlogDetailCard(asObject(selectedItem)));
        return out;
    }

    // ---------- Review Policy view ----------

    function scopeDetailCard(scopeId, entry, node) {
        const eff = asObject(entry && entry.effective);
        const rl = asObject(eff.ralphLoop);
        const qa = asObject(eff.qaPipeline);
        const gates = asObject(eff.gates);
        const spawn = asObject(eff.spawnPolicy);
        const allowedModels = Array.isArray(qa.allowedModels)
            ? qa.allowedModels.join(", ")
            : str(qa.allowedModels) || "—";
        const rows = [
            fieldRow("scopeId", "Scope ID", scopeId, { mono: true, selectable: true }),
            fieldRow("scopeType", "Scope type", str(entry && entry.scopeType) || "—"),
            fieldRow("title", "Node", node ? fmt.nodeTitle(node) : "—"),
            fieldRow("override", "Override", entry && entry.hasOwnOverride === true ? "own override" : "inherited"),
            fieldRow("enabled", "Enabled", eff.enabled === false ? "no" : "yes"),
            fieldRow(
                "ralph",
                "Ralph loop",
                "min " +
                    num(rl.minRounds, 0) +
                    " · round " +
                    num(rl.currentRound, 0) +
                    "/" +
                    num(rl.maxIterations, 0) +
                    " · unanimous " +
                    (rl.requireUnanimousPass ? "yes" : "no")
            ),
            fieldRow(
                "qa",
                "QA pipeline",
                "preset " +
                    (str(qa.preset) || "—") +
                    " · reviewers " +
                    (asArray(qa.reviewers).join(", ") || "—") +
                    " · models " +
                    (allowedModels || "—")
            ),
            fieldRow(
                "gates",
                "Gates",
                "fail closed " +
                    (gates.failClosed ? "yes" : "no") +
                    " · min score " +
                    (gates.minPassingScore != null ? gates.minPassingScore : "—") +
                    " · golden UI " +
                    (gates.goldenUiFreeze ? "frozen" : "no") +
                    " · auto debug " +
                    (gates.autoSpawnStallDebugger ? "yes" : "no")
            ),
            fieldRow(
                "spawn",
                "Spawn policy",
                "subagents " +
                    (spawn.allowSpawnSubagents ? "on" : "off") +
                    " · sub-orchestrators " +
                    (spawn.allowSpawnSubOrchestrators ? "on" : "off") +
                    " · max children " +
                    (spawn.maxChildSubagents != null ? spawn.maxChildSubagents : "—") +
                    " · max depth " +
                    (spawn.maxNestingDepth != null ? spawn.maxNestingDepth : "—") +
                    " · handoff " +
                    (str(spawn.handoffRule) || "—")
            ),
        ];
        const sourcesText = fmt.sourcesSummary(entry && entry.sources);
        if (sourcesText) rows.push(fieldRow("sources", "Sources", sourcesText));
        const customProps = eff.customProperties;
        const customEmpty =
            customProps == null ||
            customProps === "" ||
            (typeof customProps === "object" && !Array.isArray(customProps) && Object.keys(customProps).length === 0);
        if (!customEmpty) {
            const custom = typeof customProps === "string" ? customProps : JSON.stringify(customProps);
            rows.push(fieldRow("custom", "Custom properties", custom, { mono: true, selectable: true }));
        }
        if (entry && entry.ownOverrides != null) {
            rows.push(
                fieldRow("ownOverrides", "Own overrides", fmt.sourcesSummary(entry.ownOverrides) || "—", {
                    mono: true,
                    selectable: true,
                })
            );
        }
        const notes = str(eff.notes) || str(entry && entry.notes);
        if (notes) rows.push(fieldRow("notes", "Notes", notes, { selectable: true }));
        return detailCard("scope-detail", "Selected scope", rows);
    }

    function reviewPolicyView(view, panel, renderCtx) {
        const review = state.review;
        const out = [];
        if (!review || typeof review !== "object") {
            out.push(
                state.reviewError
                    ? messageCard(
                          "Review policy unavailable: " + state.reviewError,
                          "status-danger",
                          "review-unavailable",
                          "alert"
                      )
                    : messageCard("No review policy data for this session.", "text-weak")
            );
            return out;
        }
        const defaults = asObject(review.defaults);
        const presets = asObject(review.presets);
        const presetNames = Object.keys(presets);
        const rl = asObject(defaults.ralphLoop || defaults);
        const qa = asObject(defaults.qaPipeline || defaults);
        const gates = asObject(defaults.gates || defaults);
        const spawn = asObject(defaults.spawnPolicy || defaults);
        const allowed = Array.isArray(qa.allowedModels)
            ? qa.allowedModels.join(", ")
            : str(qa.allowedModels) || "—";
        out.push(
            detailCard("review-defaults", "Defaults", [
                fieldRow("presets", "Presets", presetNames.length > 0 ? presetNames.join(", ") : "—"),
                fieldRow(
                    "ralph",
                    "Ralph loop",
                    num(rl.minRounds, 0) +
                        "–" +
                        num(rl.maxIterations, 0) +
                        " rounds" +
                        (rl.enabled === false ? " · disabled" : "") +
                        (rl.requireUnanimousPass ? " · unanimous" : "")
                ),
                fieldRow(
                    "qa",
                    "QA pipeline",
                    (str(qa.preset) || "—") + " · allowed models: " + (allowed || "—")
                ),
                fieldRow(
                    "gates",
                    "Gates",
                    "min passing score " +
                        (gates.minPassingScore != null ? gates.minPassingScore : "—") +
                        (gates.failClosed ? " · fail closed" : "")
                ),
                fieldRow(
                    "spawn",
                    "Spawn policy",
                    "max children " +
                        (spawn.maxChildSubagents != null ? spawn.maxChildSubagents : "—") +
                        " · max depth " +
                        (spawn.maxNestingDepth != null ? spawn.maxNestingDepth : "—") +
                        " · handoff " +
                        (str(spawn.handoffRule) || "—")
                ),
            ])
        );
        if (state.reviewError) {
            out.push(
                messageCard("Review refresh failed: " + state.reviewError, "status-danger", "review-error", "alert")
            );
        }

        const effective = asObject(review.effectiveByScopeId);
        const nodes = renderCtx ? renderCtx.nodeById : treeNodeMap(panel);
        const order = [];
        const seenOrder = new Set();
        const treeRows = renderCtx ? renderCtx.rows : fmt.flattenTree(panel && panel.tree ? panel.tree.root : null);
        for (const item of treeRows) {
            const id = str(item.node.conversationId);
            if (id && Object.prototype.hasOwnProperty.call(effective, id) && !seenOrder.has(id)) {
                seenOrder.add(id);
                order.push(id);
            }
        }
        for (const id of Object.keys(effective)) {
            if (!seenOrder.has(id)) {
                seenOrder.add(id);
                order.push(id);
            }
        }
        if (order.length === 0) {
            out.push(messageCard("No scopes have review policy settings.", "text-weak"));
            return out;
        }
        for (const scopeId of order) {
            const entry = asObject(effective[scopeId]);
            const eff = asObject(entry.effective);
            const node = nodes[scopeId];
            const title = node
                ? fmt.nodeTitle(node)
                : (str(entry.scopeType) || "scope") + " " + fmt.shortId(scopeId);
            const selected = state.selectedScopeId === scopeId;
            const effRl = asObject(eff.ralphLoop);
            const effSpawn = asObject(eff.spawnPolicy);
            const sourcesText = fmt.sourcesSummary(entry.sources);
            const metaParts = [
                str(entry.scopeType) || "scope",
                "preset " + (str(asObject(eff.qaPipeline).preset) || "—"),
                "rounds " + num(effRl.currentRound, 0) + "/" + num(effRl.maxIterations, 0),
                "children " + (effSpawn.maxChildSubagents != null ? effSpawn.maxChildSubagents : "—"),
                "depth " + (effSpawn.maxNestingDepth != null ? effSpawn.maxNestingDepth : "—"),
                "handoff " + (str(effSpawn.handoffRule) || "—"),
            ];
            if (sourcesText) metaParts.push("sources: " + sourcesText);
            const children = [
                ui.badge({ text: str(entry.scopeType) || "scope", variant: "neutral" }),
                ui.col({ gap: 1, grow: 1, shrink: true, minW: 0 }, [
                    ui.text(title, { size: 13, weight: "medium", color: "text-strong", truncate: true }),
                    ui.text(metaParts.join(" · "), { size: 11, color: "text-weak", truncate: true }),
                ]),
            ];
            if (entry.hasOwnOverride === true) {
                children.push(ui.badge({ text: "own override", variant: "accent" }));
            } else {
                children.push(ui.text("inherited", { size: 10, color: "text-weaker" }));
            }
            out.push(
                ui.row(
                    {
                        key: "scope-" + scopeId,
                        w: "full",
                        gap: 8,
                        align: "center",
                        px: 8,
                        py: 6,
                        radius: 6,
                        fill: "surface-1",
                        border: selected ? "accent" : "border-weak",
                        hover: "surface-hover",
                        hoverTransition: "instant",
                        focusable: true,
                        selected: selected,
                        role: "button",
                        label: title + (selected ? " — selected" : ""),
                        onPress: view.Handler(function () {
                            state.selectedScopeId = scopeId;
                            fire();
                        }),
                    },
                    children
                )
            );
        }
        if (state.selectedScopeId && effective[state.selectedScopeId]) {
            const selectedId = state.selectedScopeId;
            out.push(scopeDetailCard(selectedId, asObject(effective[selectedId]), nodes[selectedId]));
        }
        return out;
    }

    // ---------- Stalled view ----------

    function stalledView(view, panel, renderCtx) {
        const summary = panel.stallSummary;
        if (!summary || typeof summary !== "object") {
            return [messageCard("Stall summary is unavailable for this session.", "text-weak")];
        }
        const out = [
            metricRow(
                [
                    ["Stalled", num(summary.stalledCount, 0)],
                    ["Auto-recoverable", num(summary.autoRecoverableCount, 0)],
                    ["Human gate", num(summary.humanGateCount, 0)],
                    ["Waiting on children", num(summary.waitingOnChildrenCount, 0)],
                ],
                "stall-metrics"
            ),
        ];
        if (num(summary.stalledCount, 0) === 0) {
            out.push(messageCard("No stalled agents detected", "status-success"));
            return out;
        }
        const byNode = asObject(summary.stalledByNodeId);
        const ids = Object.keys(byNode);
        if (ids.length === 0) {
            out.push(messageCard("No stalled node details reported.", "text-weak"));
            return out;
        }
        const nodes = renderCtx ? renderCtx.nodeById : treeNodeMap(panel);
        for (const id of ids) {
            const info = asObject(byNode[id]);
            const node = nodes[id];
            const title = node ? fmt.nodeTitle(node) : fmt.shortId(id);
            const severity = str(info.severity) || "unknown";
            const codes = asArray(info.codes).join(", ");
            const headline = str(info.headline) || "Stalled";
            const children = [
                ui.row({ gap: 6, align: "center" }, [
                    ui.badge({ text: fmt.titleCase(severity), variant: fmt.severityVariant(severity) }),
                    ui.text(title, {
                        size: 13,
                        weight: "medium",
                        color: "text-strong",
                        truncate: true,
                        grow: 1,
                        shrink: true,
                        minW: 0,
                    }),
                    ui.text(fmt.shortId(id), { size: 10, color: "text-weaker", mono: true }),
                ]),
                ui.text(headline, { size: 12, color: "text-base", wrap: true }),
            ];
            if (codes) children.push(ui.text("Codes: " + codes, { size: 11, color: "text-weak", wrap: true }));
            out.push(
                ui.col(
                    {
                        key: "stalled-" + id,
                        w: "full",
                        gap: 2,
                        pad: 8,
                        radius: 6,
                        fill: "surface-1",
                        border: "border-weak",
                    },
                    children
                )
            );
        }
        return out;
    }

    // ---------- panel build ----------

    function buildPanel(view, props) {
        const sid = str(props && props.sessionId) || state.sessionId || "";
        const panel = state.panel && typeof state.panel === "object" ? state.panel : null;
        const tree = panel ? asObject(panel.tree) : {};
        const stats = asObject(tree.stats);
        const renderCtx = buildRenderContext(panel);
        const rows = renderCtx.rows;
        const activeCount = renderCtx.groups.active.length;
        const nodeCount = typeof stats.nodeCount === "number" ? stats.nodeCount : rows.length;
        const backlogItems = panel ? asArray(panel.backlogItems) : [];
        const backlogCount =
            panel && typeof panel.backlogCount === "number" ? panel.backlogCount : backlogItems.length;
        const stallSummary = panel ? panel.stallSummary : null;
        const stalledCount =
            stallSummary && typeof stallSummary.stalledCount === "number" ? stallSummary.stalledCount : 0;

        const header = ui.col({ key: "header-content", w: "full", gap: 6 }, [
            ui.row(
                { key: "header-title-row", w: "full", gap: 8, align: "center", justify: "between" },
                [
                    ui.col({ key: "header-titles", gap: 2, grow: 1, shrink: true, minW: 0 }, [
                        ui.text(PANEL_TITLE, {
                            size: 14,
                            weight: "semibold",
                            color: "text-strong",
                            truncate: true,
                        }),
                        ui.text(PANEL_DESCRIPTION, { size: 11, color: "text-weak", truncate: true }),
                    ]),
                    ui.text(statusText(), {
                        key: "status-text",
                        size: 11,
                        color: "text-weak",
                        shrink: false,
                        role: "status",
                    }),
                ]
            ),
            ui.row({ key: "header-actions", gap: 6, align: "center", wrap: true }, [
                ui.button({
                    key: "refresh-button",
                    text: "Refresh",
                    icon: "refresh",
                    size: "small",
                    variant: "outline",
                    loading: state.loading,
                    onPress: view.Handler(function () {
                        scheduleRefresh(sid);
                    }),
                }),
                ui.button({
                    key: "web-button",
                    text: "Open web panel",
                    icon: "layout-right",
                    size: "small",
                    variant: "outline",
                    disabled: !bridge,
                    onPress: view.Handler(function () {
                        if (bridge && bridge.bootstrapUrl) System.OpenExternal(bridge.bootstrapUrl);
                    }),
                }),
            ]),
        ]);

        const tabsNode = ui.tabs({
            key: "tabs",
            items: [
                { id: "agents", label: "Agents", icon: "bullet-list", badge: activeCount + " active" },
                { id: "backlog", label: "Backlog", icon: "checklist", badge: String(backlogCount) },
                { id: "review-policy", label: "Review Policy", icon: "sliders" },
                { id: "stalled", label: "Stalled", icon: "warning", badge: String(stalledCount) },
            ],
            value: activeTab,
            variant: "pill",
            size: "small",
            w: "full",
            onChange: view.Handler(function (event) {
                const next = event && event.value;
                if (typeof next === "string" && TABS.indexOf(next) !== -1 && next !== activeTab) {
                    activeTab = next;
                    const firstReviewActivation = next === "review-policy" && !reviewTabActivated;
                    if (next === "review-policy") reviewTabActivated = true;
                    fire();
                    if (next === "review-policy") {
                        const sid = currentSessionId();
                        if (sid && (firstReviewActivation || !state.review || state.reviewError)) {
                            scheduleRefresh(sid);
                        }
                    }
                }
            }),
        });

        const body = [];
        if (state.loading && !panel) {
            body.push(ui.text("Refreshing...", { key: "loading-text", size: 11, color: "text-weak", role: "status" }));
        }
        if (!bridgeLoaded) {
            body.push(messageCard("Connecting to the local panel bridge...", "text-weak"));
        } else if (!bridge) {
            body.push(offlineCard());
        } else if (!panel) {
            if (state.error) {
                body.push(errorCard(view, sid, state.error));
            } else if (!state.loading) {
                body.push(messageCard("No data loaded yet. Press Refresh to fetch the panel state.", "text-weak"));
            }
        } else {
            if (state.error) body.push(errorCard(view, sid, state.error));
            if (panel.truncated === true) {
                body.push(
                    ui.text("Some data was truncated by limits.", {
                        key: "truncated-note",
                        size: 11,
                        color: "text-weak",
                    })
                );
            }
            if (activeTab === "backlog") {
                for (const node of backlogView(view, panel)) body.push(node);
            } else if (activeTab === "review-policy") {
                for (const node of reviewPolicyView(view, panel, renderCtx)) body.push(node);
            } else if (activeTab === "stalled") {
                for (const node of stalledView(view, panel, renderCtx)) body.push(node);
            } else {
                for (const node of agentsView(view, panel, renderCtx, stats)) body.push(node);
            }
        }

        return ui.col(
            { key: "orchestrator-backlog-root", w: "full", grow: 1, gap: 0, fill: "bg-base" },
            [
                ui.col({ key: "header", w: "full", gap: 8, pad: 12, pb: 8 }, [header]),
                ui.col({ key: "tabs", w: "full", px: 12, pb: 4 }, [tabsNode]),
                ui.col({ key: "body", gap: 10, w: "full", grow: 1, scrollY: true, pad: 12 }, body),
            ]
        );
    }

    function renderErrorNode(err) {
        return ui.col({ key: "panel-error", w: "full", pad: 12, gap: 6 }, [
            ui.text("Orchestrators & Backlog failed to render", {
                size: 13,
                weight: "semibold",
                color: "status-danger",
                role: "alert",
            }),
            ui.text(errMessage(err), { size: 12, color: "text-base", wrap: true }),
        ]);
    }

    function renderPanel(view, props) {
        try {
            const sid = str(props && props.sessionId);
            if (!disposed && sid) enableAutoRefresh();
            if (!disposed && sid && state.sessionId !== sid && fallbackSession !== sid && !state.loading) {
                fallbackSession = sid;
                task.spawn(async function () {
                    await task.wait();
                    if (!disposed && fallbackSession === sid) await refresh(sid);
                });
            }
            const version = [
                changed.Version(),
                sid,
                activeTab,
                view.dark ? "d" : "l",
                bridgeLoaded ? "1" : "0",
                bridge ? bridge.url : "",
                state.loading ? "1" : "0",
                state.panel ? "1" : "0",
                state.review ? "1" : "0",
                state.error || "",
                state.reviewError || "",
                state.updatedAt != null ? state.updatedAt : 0,
                state.selectedNodeId || "",
                state.selectedBacklogId || "",
                state.selectedScopeId || "",
                props && props.width ? String(props.width) : "",
            ].join(":");
            return view.Memo("orchestrator-backlog-panel", version, function () {
                try {
                    return buildPanel(view, props);
                } catch (err) {
                    return renderErrorNode(err);
                }
            });
        } catch (err) {
            return renderErrorNode(err);
        }
    }

    ctx.AddPanel({
        id: PANEL_ID,
        title: PANEL_TITLE,
        description: PANEL_DESCRIPTION,
        icon: "bullet-list",
        launcher: true,
        mobile: { title: PANEL_TITLE, order: 30, kind: "menu", icon: "bullet-list" },
        onFocus: function (props) {
            scheduleRefresh(props && props.sessionId);
            enableAutoRefresh();
        },
        render: renderPanel,
    });
});
