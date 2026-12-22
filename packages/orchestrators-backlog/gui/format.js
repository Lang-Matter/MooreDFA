// Pure formatting and mapping helpers for the Orchestrators & Backlog panel.

// Length of the deterministic 32-bit FNV-1a hash rendered as 8 hex chars.
function idHash(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ("00000000" + h.toString(16)).slice(-8);
}

// Unambiguous short form for a conversation/session ID.
//
// Sessions created in the same batch share long prefixes (for example
// `ses_d69f...`), so taking only the first N characters collapses distinct
// sessions into the same label. Instead, render `head…tail·hash` where the
// head keeps recognisable context, the tail distinguishes same-batch
// sessions, and a short deterministic hash of the full ID separates IDs
// that would otherwise share both head and tail. The full ID is never lost:
// callers keep the original `conversationId` for the detail view.
function shortId(id, length) {
    const defaultLength = 12;
    let n = typeof length === "number" && isFinite(length) && length >= 1 ? Math.floor(length) : defaultLength;
    if (n < 1) n = defaultLength;
    const raw = typeof id === "string" ? id : id == null ? "" : String(id);
    const text = raw.trim();
    if (text === "") return "";
    if (text.length <= n) return text;
    const hash = idHash(text);
    if (n >= 8) {
        const hashLen = 2;
        const available = n - 2 - hashLen; // ellipsis + separator + hash
        const headLen = Math.max(1, Math.floor(available / 2));
        const tailLen = Math.max(1, available - headLen);
        return (
            text.slice(0, headLen) +
            "…" +
            text.slice(text.length - tailLen) +
            "·" +
            hash.slice(0, hashLen)
        );
    }
    if (n >= 5) {
        const hashLen = 1;
        const available = n - 1 - hashLen;
        const headLen = Math.max(1, Math.floor(available / 2));
        const tailLen = Math.max(1, available - headLen);
        return text.slice(0, headLen) + "…" + text.slice(text.length - tailLen) + hash.slice(0, hashLen);
    }
    if (n === 1) return "…";
    return text.slice(0, n - 1) + "…";
}

// Deterministically disambiguate a batch of IDs whose short forms would still
// collide (for example identical duplicate IDs or adversarial head/tail/hash
// matches). Colliding entries receive a stable `-2`, `-3`, ... suffix in input
// order so repeated renders of the same list produce the same labels.
function distinctShortIds(ids, length) {
    const list = Array.isArray(ids) ? ids : [];
    const used = Object.create(null);
    const out = [];
    for (let i = 0; i < list.length; i++) {
        const base = shortId(list[i], length);
        let candidate = base;
        if (used[candidate]) {
            let k = 2;
            while (used[base + "-" + k]) k++;
            candidate = base + "-" + k;
        }
        used[candidate] = true;
        out.push(candidate);
    }
    return out;
}

function titleCase(value) {
    if (value == null) return "";
    const text = String(value).replace(/[_-]+/g, " ").trim();
    if (text === "") return "";
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function toDate(value) {
    if (value == null || value === "") return null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
}

function pad2(n) {
    return n < 10 ? "0" + n : String(n);
}

/** Local wall-clock time `HH:MM:SS`. */
function formatLocalTime(value) {
    const d = toDate(value);
    if (!d) return "—";
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
}

/** Local timestamp `YYYY-MM-DD HH:MM`. */
function formatTimestamp(value) {
    const d = toDate(value);
    if (!d) return "—";
    return (
        d.getFullYear() +
        "-" +
        pad2(d.getMonth() + 1) +
        "-" +
        pad2(d.getDate()) +
        " " +
        pad2(d.getHours()) +
        ":" +
        pad2(d.getMinutes())
    );
}

function liveStatusVariant(status) {
    const s = String(status == null ? "" : status).toLowerCase();
    if (s === "running") return "success";
    if (s === "killed" || s === "failed" || s === "error") return "danger";
    return "neutral";
}

function backlogStatusVariant(status) {
    const s = String(status == null ? "" : status).toLowerCase();
    if (s === "sent") return "success";
    if (s === "held") return "warning";
    return "neutral";
}

function severityVariant(severity) {
    const s = String(severity == null ? "" : severity).toLowerCase();
    if (s === "critical" || s === "high") return "danger";
    if (s === "medium" || s === "human_gate") return "warning";
    return "neutral";
}

/** Flatten a tree rooted at `root` into preorder `{ node, depth }` entries. */
function flattenTree(root) {
    const out = [];
    if (!root || typeof root !== "object") return out;
    const seen = typeof Set === "function" ? new Set() : null;
    const stack = [{ node: root, depth: 0 }];
    while (stack.length > 0 && out.length < 10000) {
        const entry = stack.pop();
        const node = entry.node;
        if (!node || typeof node !== "object") continue;
        const id = node.conversationId;
        if (seen && id != null) {
            if (seen.has(id)) continue;
            seen.add(id);
        }
        out.push({ node: node, depth: entry.depth });
        const children = Array.isArray(node.children) ? node.children : [];
        for (let i = children.length - 1; i >= 0; i--) {
            stack.push({ node: children[i], depth: entry.depth + 1 });
        }
    }
    return out;
}

function nodeTitle(node) {
    if (!node || typeof node !== "object") return "Unknown node";
    return node.role || node.typeName || node.kind || shortId(node.conversationId) || "Unknown node";
}

// True when a tree node is currently running (live status takes precedence,
// falling back to the snapshot status). Used to separate Active vs Idle rows.
function isActiveNode(node) {
    if (!node || typeof node !== "object") return false;
    const live = String(node.liveStatus == null ? "" : node.liveStatus).toLowerCase();
    const status = String(node.status == null ? "" : node.status).toLowerCase();
    return live === "running" || status === "running";
}

// Split flattened tree rows (or raw nodes) into Active (running) and Idle
// history groups while preserving the original preorder inside each group.
function partitionAgents(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const active = [];
    const idle = [];
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        const node = item && typeof item === "object" && item.node ? item.node : item;
        if (isActiveNode(node)) active.push(item);
        else idle.push(item);
    }
    return { active: active, idle: idle };
}

// Text depth cue for a flattened tree row at `depth` (0 = root, no cue).
function depthCue(depth) {
    const d = typeof depth === "number" && isFinite(depth) && depth > 0 ? Math.min(Math.floor(depth), 16) : 0;
    if (d === 0) return "";
    return "  ".repeat(d - 1) + "└─ ";
}

function recipientLabel(recipient) {
    if (recipient == null) return "general";
    if (typeof recipient === "string") return recipient !== "" ? recipient : "general";
    if (typeof recipient !== "object") return "general";
    if (recipient.syntaxToken) return String(recipient.syntaxToken);
    if (recipient.role) return String(recipient.role);
    if (recipient.conversationId) return shortId(recipient.conversationId);
    return "general";
}

function reviewSummaryLine(summary) {
    if (!summary || typeof summary !== "object") return "";
    const parts = [];
    if (summary.preset) parts.push(String(summary.preset));
    if (summary.scopeType) parts.push(String(summary.scopeType));
    if (summary.hasOwnOverride) parts.push("own override");
    if (summary.enabled === false) parts.push("disabled");
    const minRounds = summary.minRounds != null ? summary.minRounds : 0;
    const current = summary.currentRound != null ? summary.currentRound : 0;
    const max = summary.maxIterations != null ? summary.maxIterations : 0;
    parts.push("rounds " + current + "/" + max + " (min " + minRounds + ")");
    parts.push("spawn " + (summary.allowSpawnSubagents ? "on" : "off"));
    if (summary.maxChildSubagents != null) parts.push("max children " + summary.maxChildSubagents);
    if (summary.handoffRule) parts.push("handoff " + summary.handoffRule);
    return parts.join(" · ");
}

function sourcesSummary(sources) {
    if (sources == null) return "";
    if (typeof sources === "string") return sources;
    if (Array.isArray(sources)) {
        return sources
            .map(function (s) {
                return typeof s === "string" ? s : JSON.stringify(s);
            })
            .join(", ");
    }
    if (typeof sources === "object") {
        const keys = Object.keys(sources);
        if (keys.length === 0) return "";
        return keys
            .map(function (k) {
                const v = sources[k];
                const text =
                    typeof v === "string"
                        ? v
                        : typeof v === "number" || typeof v === "boolean"
                          ? String(v)
                          : JSON.stringify(v);
                return k + ": " + text;
            })
            .join(" · ");
    }
    return String(sources);
}

module.exports = {
    shortId: shortId,
    distinctShortIds: distinctShortIds,
    isActiveNode: isActiveNode,
    partitionAgents: partitionAgents,
    depthCue: depthCue,
    titleCase: titleCase,
    formatLocalTime: formatLocalTime,
    formatTimestamp: formatTimestamp,
    liveStatusVariant: liveStatusVariant,
    backlogStatusVariant: backlogStatusVariant,
    severityVariant: severityVariant,
    flattenTree: flattenTree,
    nodeTitle: nodeTitle,
    recipientLabel: recipientLabel,
    reviewSummaryLine: reviewSummaryLine,
    sourcesSummary: sourcesSummary,
};
