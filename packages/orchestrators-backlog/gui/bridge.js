// Loopback client for the orchestrator-backlog panel service.
// Reads `gui-bridge.json` from the plugin data dir and calls MCP tools over HTTP.

const BRIDGE_FILENAME = "gui-bridge.json";
const SERVICE_NAME = "orchestrator-backlog-panel";
const SCHEMA_VERSION = 1;
const TOOL_PATH = "/api/tool";
const TOOL_TIMEOUT_SECONDS = 20;

function truncate(text, max) {
    const value = typeof text === "string" ? text : String(text == null ? "" : text);
    return value.length > max ? value.slice(0, max - 1) + "…" : value;
}

function messageOf(err, fallback) {
    if (err && typeof err.message === "string" && err.message !== "") return err.message;
    if (typeof err === "string" && err !== "") return err;
    return fallback;
}

function canonicalHostname(hostname) {
    return String(hostname == null ? "" : hostname)
        .replace(/^\[|\]$/g, "")
        .toLowerCase();
}

function isLoopbackHostName(raw) {
    const host = String(raw == null ? "" : raw)
        .trim()
        .replace(/^\[|\]$/g, "")
        .toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/** True only for `http://` loopback origins with no credentials and root/empty path. */
function isLoopbackHttpUrl(raw) {
    if (typeof raw !== "string" || raw.trim() === "") return false;
    try {
        const u = new URL(raw);
        if (u.protocol !== "http:") return false;
        if (u.username || u.password) return false;
        if (!isLoopbackHostName(canonicalHostname(u.hostname))) return false;
        if (u.pathname !== "/" && u.pathname !== "") return false;
        if (u.search || u.hash) return false;
        const port = Number(u.port || "80");
        return Number.isInteger(port) && port >= 1 && port <= 65535;
    } catch {
        return false;
    }
}

function sameOriginBootstrapUrl(candidate, urlOrigin, token) {
    const fallback = urlOrigin + "/?token=" + encodeURIComponent(token);
    if (typeof candidate !== "string" || candidate.trim() === "") return fallback;
    try {
        const u = new URL(candidate);
        if (u.protocol !== "http:") return fallback;
        if (u.username || u.password) return fallback;
        if (!isLoopbackHostName(canonicalHostname(u.hostname))) return fallback;
        if (u.origin !== urlOrigin) return fallback;
        return candidate;
    } catch {
        return fallback;
    }
}

/** Parse and validate bridge discovery JSON. Returns null when absent or invalid. */
function parseBridge(raw) {
    if (typeof raw !== "string" || raw.trim() === "") return null;
    let obj;
    try {
        obj = JSON.parse(raw.replace(/^\uFEFF/, ""));
    } catch {
        return null;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    if (obj.schemaVersion !== SCHEMA_VERSION) return null;
    if (obj.service !== SERVICE_NAME) return null;
    if (typeof obj.url !== "string" || obj.url.trim() === "") return null;
    if (typeof obj.token !== "string") return null;
    if (!isLoopbackHttpUrl(obj.url)) return null;
    let parsedUrl;
    try {
        parsedUrl = new URL(obj.url);
    } catch {
        return null;
    }
    const effectivePort = Number(parsedUrl.port || "80");
    if (obj.host !== undefined && obj.host !== null && obj.host !== "") {
        if (typeof obj.host !== "string" || !isLoopbackHostName(obj.host)) return null;
    }
    if (obj.port !== undefined && obj.port !== null) {
        if (typeof obj.port !== "number" || !Number.isInteger(obj.port) || obj.port < 1 || obj.port > 65535) {
            return null;
        }
        if (obj.port !== effectivePort) return null;
    }
    const url = parsedUrl.origin;
    return {
        schemaVersion: obj.schemaVersion,
        service: obj.service,
        host: typeof obj.host === "string" ? obj.host : "",
        port: typeof obj.port === "number" ? obj.port : effectivePort,
        url: url,
        bootstrapUrl: sameOriginBootstrapUrl(obj.bootstrapUrl, url, obj.token),
        token: obj.token,
        updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : "",
    };
}

/** Read `gui-bridge.json` via App.ReadDataFileAsync. Never throws. */
async function readBridge(App) {
    if (!App || typeof App.ReadDataFileAsync !== "function") return null;
    try {
        const raw = await App.ReadDataFileAsync(BRIDGE_FILENAME);
        return parseBridge(raw);
    } catch {
        return null;
    }
}

function normalizeResponse(res) {
    if (!res || typeof res !== "object") {
        return { ok: false, status: 0, json: null, text: "", error: "No response from panel bridge" };
    }
    const status = typeof res.status === "number" ? res.status : res.ok === true ? 200 : 0;
    return {
        ok: res.ok === true || (status >= 200 && status < 300),
        status: status,
        json: res.json !== undefined ? res.json : null,
        text: typeof res.text === "string" ? res.text : "",
        error: typeof res.error === "string" ? res.error : undefined,
    };
}

/** POST { name, args } to `<bridge.url>/api/tool` with the bearer token. */
async function fetchTool(Http, bridge, name, args) {
    if (!Http || typeof Http.FetchAsync !== "function") {
        return { ok: false, status: 0, json: null, text: "", error: "HTTP service unavailable" };
    }
    if (!bridge || typeof bridge.url !== "string" || bridge.url === "") {
        return { ok: false, status: 0, json: null, text: "", error: "Panel bridge URL unavailable" };
    }
    let res;
    try {
        res = await Http.FetchAsync({
            url: bridge.url.replace(/\/+$/, "") + TOOL_PATH,
            method: "POST",
            headers: { Authorization: "Bearer " + bridge.token },
            json: { name: name, args: args || {} },
            timeout: TOOL_TIMEOUT_SECONDS,
        });
    } catch (err) {
        return { ok: false, status: 0, json: null, text: "", error: messageOf(err, "Request failed") };
    }
    return normalizeResponse(res);
}

/**
 * Call a tool, and on HTTP 401 re-read gui-bridge.json once and retry once
 * (the panel service rotates its token on restart).
 */
async function callToolWithRetry(Http, App, bridge, name, args) {
    const first = await fetchTool(Http, bridge, name, args);
    if (first.status !== 401) return { response: first, bridge: bridge };
    const reloaded = await readBridge(App);
    if (!reloaded) return { response: first, bridge: bridge };
    const retried = await fetchTool(Http, reloaded, name, args);
    return { response: retried, bridge: reloaded };
}

function errorTextFromMcp(json) {
    if (!json || typeof json !== "object") return "";
    const content = Array.isArray(json.content) ? json.content : [];
    const texts = [];
    for (const part of content) {
        if (part && part.type === "text" && typeof part.text === "string" && part.text.trim() !== "") {
            texts.push(part.text.trim());
        }
    }
    if (texts.length > 0) return texts.join("\n");
    if (typeof json.error === "string") return json.error;
    return "";
}

/** Turn a raw HTTP result into `{ ok, data, error }` using the MCP tool result shape. */
function interpretToolResponse(res) {
    if (!res || typeof res !== "object") {
        return { ok: false, data: null, error: "No response from panel bridge" };
    }
    if (res.status === 0 && res.error) return { ok: false, data: null, error: res.error };
    const json = res.json;
    if (!res.ok) {
        const detail =
            errorTextFromMcp(json) ||
            (typeof res.text === "string" && res.text.trim() !== "" ? res.text.trim() : "") ||
            res.error ||
            "HTTP " + res.status;
        return { ok: false, data: null, error: truncate(detail, 500) };
    }
    if (!json || typeof json !== "object") {
        return { ok: false, data: null, error: "Bridge returned an invalid JSON response" };
    }
    if (json.isError === true) {
        return { ok: false, data: null, error: truncate(errorTextFromMcp(json) || "Tool call failed", 500) };
    }
    const data = json.structuredContent;
    if (!data || typeof data !== "object") {
        return { ok: false, data: null, error: truncate(errorTextFromMcp(json) || "Tool returned no structured data", 500) };
    }
    return { ok: true, data: data, error: null };
}

module.exports = {
    BRIDGE_FILENAME: BRIDGE_FILENAME,
    SERVICE_NAME: SERVICE_NAME,
    SCHEMA_VERSION: SCHEMA_VERSION,
    TOOL_PATH: TOOL_PATH,
    TOOL_TIMEOUT_SECONDS: TOOL_TIMEOUT_SECONDS,
    parseBridge: parseBridge,
    isLoopbackHttpUrl: isLoopbackHttpUrl,
    sameOriginBootstrapUrl: sameOriginBootstrapUrl,
    readBridge: readBridge,
    normalizeResponse: normalizeResponse,
    fetchTool: fetchTool,
    callToolWithRetry: callToolWithRetry,
    errorTextFromMcp: errorTextFromMcp,
    interpretToolResponse: interpretToolResponse,
};
