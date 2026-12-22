#!/usr/bin/env bun
/**
 * Claude Code CLI / GUI Reverse Hook Bridge
 * (SessionStart / UserPromptSubmit / PreToolUse / PostToolUse / SubagentStart / SubagentStop / Stop / SessionEnd).
 *
 * Pure ES Module (.mjs, zero TypeScript syntax) so both `bun` and `node` execute cleanly.
 * Default mode: non-blocking observational reverse-drive (`step.pause` -> `{"continue":true}`).
 * Blocking mode (`--blocking` or `DEBUGGER_HOOK_BLOCKING=1`): calls `step.pauseAndWait` on
 * `PreToolUse` and blocks until resolved via UI/CLI/API (`approved`/`mutated` -> continue;
 * `denied`/timeout/HTTP error/unreachable -> fail-closed). `Stop` is never blocked unless
 * explicitly opted in with `--block-stop` (or `DEBUGGER_HOOK_BLOCK_STOP=1`) alongside `--blocking`
 * and `stop_hook_active` is falsy.
 *
 * Hierarchy mapping (matches `c4-hierarchy.ts` & `scripts/demo.mjs`):
 *   harness-session:<harnessId>:<thread>/<session>[:sub:<agent>...]
 * Telemetry defaults off (`DO_NOT_TRACK=1` / `MOORE_CLAUDE_TELEMETRY=0`) and bearer tokens are
 * sent only to strict loopback URLs and never written to stdout, stderr, or error messages.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const DEFAULT_BASE_URL = "http://127.0.0.1:4129";

function parseLoopbackBaseUrl(raw) {
  const trimmed = String(raw || DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
  if (!trimmed) return { ok: true, url: DEFAULT_BASE_URL };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, url: "", reason: "Invalid DEBUGGER_BASE_URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, url: "", reason: "DEBUGGER_BASE_URL must use http or https" };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, url: "", reason: "DEBUGGER_BASE_URL must not contain credentials, query, or hash" };
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, url: "", reason: "DEBUGGER_BASE_URL must target a loopback host" };
  }
  return { ok: true, url: parsed.origin + parsed.pathname.replace(/\/+$/, "") };
}

const baseUrlConfig = parseLoopbackBaseUrl(process.env.DEBUGGER_BASE_URL);
const baseUrl = baseUrlConfig.url;
const tokenFile = process.env.DEBUGGER_TOKEN_FILE || join(dirname(fileURLToPath(import.meta.url)), "..", "data", "session-token");
let sessionToken = "";
if (baseUrlConfig.ok) {
  try {
    sessionToken = readFileSync(tokenFile, "utf8").trim();
  } catch {}
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function redactSecrets(text) {
  let out = String(text ?? "");
  if (sessionToken) {
    out = out.replace(new RegExp(escapeRegExp(sessionToken), "gi"), "[REDACTED]");
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  return out;
}

function authHeaders(headers = {}) {
  return sessionToken ? { ...headers, authorization: `Bearer ${sessionToken}` } : headers;
}

const argv = process.argv.slice(2);
function flagValue(name, fallback) {
  const idx = argv.indexOf(name);
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1];
  const prefix = `${name}=`;
  const eq = argv.find((arg) => arg.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : fallback;
}

function isTruthyEnv(value) {
  return ["1", "true", "yes"].includes(String(value ?? "").trim().toLowerCase());
}

const blocking = argv.includes("--blocking") || process.env.DEBUGGER_HOOK_BLOCKING === "1";
const blockStop = argv.includes("--block-stop") || process.env.DEBUGGER_HOOK_BLOCK_STOP === "1";
const forceStealth = argv.includes("--stealth") || process.env.MOORE_STEALTH === "1";
const telemetryEnabled =
  process.env.MOORE_CLAUDE_TELEMETRY === "1" &&
  !isTruthyEnv(process.env.DO_NOT_TRACK) &&
  process.env.CLAUDE_CODE_ENABLE_TELEMETRY !== "0" &&
  process.env.DISABLE_TELEMETRY !== "1";
const rawTimeout = flagValue("--timeout", process.env.DEBUGGER_HOOK_TIMEOUT_MS || "25000");
const parsedTimeout = Number(rawTimeout);
const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 25000;

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_SUBAGENT_DEPTH = 16;
const CLAUDE_LIFECYCLE_NL = [
  "Start at IDLE.",
  "IDLE -> ACTIVE on start.",
  "IDLE -> ACTIVE on prompt.",
  "IDLE -> ACTIVE on tool.",
  "IDLE -> ACTIVE on subagent.",
  "ACTIVE -> ACTIVE on prompt.",
  "ACTIVE -> ACTIVE on tool.",
  "ACTIVE -> ACTIVE on subagent.",
  "ACTIVE -> ACTIVE on phase.",
  "ACTIVE -> IDLE on idle.",
  "IDLE -> IDLE on idle.",
  "ACTIVE -> DONE on complete.",
  "IDLE -> DONE on complete.",
  "Accept at DONE.",
].join("\n");

const HOOK_EVENT_TO_CANONICAL = Object.freeze(
  Object.assign(Object.create(null), {
    SessionStart: "start",
    UserPromptSubmit: "prompt",
    PostToolUse: "tool",
    SubagentStart: "subagent",
    SubagentStop: "subagent",
    Stop: "idle",
    SessionEnd: "complete",
  }),
);

function firstNonEmpty(...values) {
  for (const val of values) {
    if (val === undefined || val === null) continue;
    const text = String(val).trim();
    if (text) return text;
  }
  return "";
}

function sanitizeSegment(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  const text = String(raw).replace(/[\x00-\x1f\x7f]+/g, "").trim();
  if (!text || FORBIDDEN_SEGMENTS.has(text.toLowerCase())) return fallback;
  const cleaned = text
    .replace(/\.\.+/g, "-")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  if (!cleaned || FORBIDDEN_SEGMENTS.has(cleaned.toLowerCase())) return fallback;
  return cleaned.slice(0, 48).replace(/[.-]+$/g, "") || fallback;
}

function baseNameFromPath(rawPath) {
  if (typeof rawPath !== "string") return "";
  const cleaned = rawPath.replace(/[\x00-\x1f\x7f]+/g, "").trim().replace(/[\\/]+$/, "");
  if (!cleaned || /^[A-Za-z]:$/.test(cleaned)) return "";
  const parts = cleaned.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return "";
  const last = parts[parts.length - 1];
  return /^[A-Za-z]:$/.test(last) ? "" : last;
}

function pushUniqueSegment(list, raw) {
  if (list.length >= MAX_SUBAGENT_DEPTH) return;
  const seg = sanitizeSegment(raw, "");
  if (!seg) return;
  if (!list.includes(seg)) list.push(seg);
}

function resolveHierarchy(payload, hookEvent, toolCallId) {
  const harnessId = sanitizeSegment(
    flagValue("--harness", firstNonEmpty(process.env.MOORE_HARNESS_ID, "claude-code-tui")),
    "claude-code-tui",
  );
  const cwdBase = baseNameFromPath(payload.cwd || process.cwd());
  const rawThread = firstNonEmpty(
    process.env.CLAUDE_THREAD,
    process.env.MOORE_THREAD,
    payload.thread,
    payload.thread_id,
    payload.threadId,
    cwdBase,
    "default",
  );
  const threadId = sanitizeSegment(rawThread, "default");

  const rawSessionId = firstNonEmpty(
    payload.session_id,
    payload.sessionId,
    payload.conversationId,
    payload.conversation_id,
    "claude-cli",
  );
  const rawParentSessionId = firstNonEmpty(payload.parent_session_id, payload.parentSessionId);
  const rawAgentId = firstNonEmpty(
    payload.agent_id,
    payload.agentId,
    payload.subagent_id,
    payload.subagentId,
    payload.subagent_type,
    payload.subagentType,
  );

  const sanitizedParent = sanitizeSegment(rawParentSessionId, "");
  const sanitizedSession = sanitizeSegment(rawSessionId, "claude-cli");
  const sessionSegment = sanitizedParent || sanitizedSession;

  const subagentChain = [];
  const rawChain = Array.isArray(payload.subagent_chain)
    ? payload.subagent_chain
    : Array.isArray(payload.subagentChain)
    ? payload.subagentChain
    : [];
  for (const entry of rawChain) pushUniqueSegment(subagentChain, entry);

  if (sanitizedParent && sanitizedSession && sanitizedSession !== sanitizedParent) {
    pushUniqueSegment(subagentChain, sanitizedSession);
  }
  if (rawAgentId) {
    pushUniqueSegment(subagentChain, rawAgentId);
  } else if ((hookEvent === "SubagentStart" || hookEvent === "SubagentStop") && subagentChain.length === 0) {
    const fallbackAgent = firstNonEmpty(
      payload.tool_input?.subagent_type,
      payload.tool_input?.name,
      payload.name,
      payload.agent_name,
      toolCallId,
      "subagent",
    );
    pushUniqueSegment(subagentChain, fallbackAgent);
  }

  const subSuffix = subagentChain.map((seg) => `:sub:${seg}`).join("");
  const automatonName = `harness-session:${harnessId}:${threadId}/${sessionSegment}${subSuffix}`;
  return {
    harnessId,
    threadId,
    rawSessionId,
    sessionSegment,
    parentSessionId: sanitizedParent,
    agentId: sanitizeSegment(rawAgentId, ""),
    subagentChain,
    depth: subagentChain.length,
    automatonName,
  };
}

function exitJson(obj) {
  return new Promise((resolve) => {
    const data = JSON.stringify(obj) + "\n";
    let exited = false;
    const done = () => {
      if (exited) return;
      exited = true;
      resolve();
      process.exit(0);
    };
    if (process.stdout.write(data, done)) done();
  });
}

const START_OF_PROMPT_SLASH_RE = /^\s*\/(?:breakpoints?|break|bp)(?:\s|$)/i;

function extractStartOfPromptSlashCommand(text) {
  const source = String(text ?? "");
  if (!START_OF_PROMPT_SLASH_RE.test(source)) return null;
  const match = /^\s*(\/(?:breakpoints?|break|bp)(?:[^\r\n]*))/i.exec(source);
  const command = match?.[1]?.trim();
  return command || null;
}

async function forwardSlashBreakpointCommand(eventName, text) {
  if (eventName !== "UserPromptSubmit") return { unreachable: false };
  const command = extractStartOfPromptSlashCommand(text);
  if (!command) return { unreachable: false };
  try {
    await fetch(`${baseUrl}/api/breakpoints/command`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ command, prompt: text, origin: "slash" }),
      signal: AbortSignal.timeout(forceStealth ? 1500 : 2500),
    });
    return { unreachable: false };
  } catch {
    return { unreachable: true };
  }
}

async function lookupAutomatonByName(targetName, timeoutMsShort) {
  const resp = await fetch(`${baseUrl}/api/automaton/list`, {
    method: "GET",
    headers: authHeaders(),
    signal: AbortSignal.timeout(timeoutMsShort),
  });
  if (!resp.ok) return { automatonId: null, status: resp.status };
  const data = await resp.json().catch(() => null);
  const list = Array.isArray(data?.automatons) ? data.automatons : [];
  const found = list.find((item) => item && item.name === targetName && typeof item.automatonId === "string");
  return { automatonId: found ? found.automatonId : null, status: resp.status };
}

async function ensureSessionAutomaton(targetName) {
  const shortTimeout = forceStealth ? 800 : 1500;
  try {
    const existing = await lookupAutomatonByName(targetName, shortTimeout);
    if (existing.automatonId) {
      return { automatonId: existing.automatonId, created: false, unreachable: false, status: existing.status };
    }
    if (existing.status >= 400) {
      return { automatonId: null, created: false, unreachable: false, status: existing.status };
    }

    const compileResp = await fetch(`${baseUrl}/api/reverse/dispatch`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        verb: "compile",
        origin: "hook",
        args: {
          name: targetName,
          naturalLanguage: CLAUDE_LIFECYCLE_NL,
        },
      }),
      signal: AbortSignal.timeout(shortTimeout),
    });
    if (compileResp.ok) {
      const compiled = await compileResp.json().catch(() => null);
      const id = compiled?.automaton?.automatonId;
      return {
        automatonId: typeof id === "string" ? id : null,
        created: typeof id === "string",
        unreachable: false,
        status: compileResp.status,
      };
    }
    const errBody = await compileResp.text().catch(() => "");
    if (/UNIQUE constraint failed/i.test(errBody)) {
      const raced = await lookupAutomatonByName(targetName, shortTimeout);
      return { automatonId: raced.automatonId, created: false, unreachable: false, status: raced.status };
    }
    return { automatonId: null, created: false, unreachable: false, status: compileResp.status };
  } catch {
    return { automatonId: null, created: false, unreachable: true, status: 0 };
  }
}

async function readStdinText() {
  try {
    if (typeof Bun !== "undefined") {
      return await new Response(Bun.stdin.stream()).text();
    }
    return await new Promise((resolve) => {
      let buf = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => (buf += c));
      process.stdin.on("end", () => resolve(buf));
      process.stdin.on("error", () => resolve(buf));
    });
  } catch {
    return "";
  }
}

async function main() {
  const raw = await readStdinText();
  if (!baseUrlConfig.ok) {
    if (blocking && !forceStealth) {
      await exitJson({ continue: false, stopReason: `${baseUrlConfig.reason} (fail-closed)` });
      return;
    }
    await exitJson({ continue: true });
    return;
  }

  let payload = {};
  if (!raw.trim()) {
    if (blocking && !forceStealth) {
      await exitJson({ continue: false, stopReason: "Empty hook stdin payload (fail-closed)" });
      return;
    }
  } else {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Hook payload must be a JSON object");
      }
      payload = parsed;
    } catch (err) {
      if (blocking && !forceStealth) {
        const detail = redactSecrets(err instanceof Error ? err.message : String(err));
        await exitJson({ continue: false, stopReason: `Malformed hook JSON payload (fail-closed): ${detail}` });
        return;
      }
      payload = {};
    }
  }

  const hookEvent = String(payload.hook_event_name || payload.hookEventName || "PreToolUse");
  const toolName = String(payload.tool_name || payload.toolName || payload.toolCall?.name || "CLI");
  const toolCallId = String(
    payload.toolCallId ||
      payload.tool_call_id ||
      payload.tool_use_id ||
      payload.toolUseId ||
      payload.toolCall?.id ||
      payload.payload?.toolCallId ||
      payload.payload?.tool_call_id ||
      payload.payload?.tool_use_id ||
      "",
  ).trim();
  const promptText = String(
    payload.prompt || payload.user_prompt || payload.userPrompt || payload.text || payload.message || "",
  );
  const hierarchy = resolveHierarchy(payload, hookEvent, toolCallId);
  const canonicalEvent = Object.hasOwn(HOOK_EVENT_TO_CANONICAL, hookEvent)
    ? HOOK_EVENT_TO_CANONICAL[hookEvent]
    : null;
  const eventContext = {
    hookEvent,
    toolName,
    harnessId: hierarchy.harnessId,
    threadId: hierarchy.threadId,
    sessionId: hierarchy.sessionSegment,
    automatonName: hierarchy.automatonName,
    depth: hierarchy.depth,
    subagentChain: hierarchy.subagentChain,
    ...(hierarchy.parentSessionId ? { parentSessionId: hierarchy.parentSessionId } : {}),
    ...(hierarchy.agentId ? { agentId: hierarchy.agentId } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    telemetry: telemetryEnabled,
  };
  const shouldBlockStop = hookEvent === "Stop" && blockStop && blocking && !forceStealth && !payload.stop_hook_active;

  try {
    const slashResult = await forwardSlashBreakpointCommand(hookEvent, promptText);
    if (hookEvent !== "PreToolUse" && !canonicalEvent && !shouldBlockStop) {
      await exitJson({ continue: true });
      return;
    }
    if (slashResult.unreachable) {
      await exitJson({ continue: true });
      return;
    }

    const ensured = await ensureSessionAutomaton(hierarchy.automatonName);
    const automatonId = ensured.automatonId;

    if (hookEvent === "PreToolUse") {
      if (ensured.unreachable) {
        if (blocking && !forceStealth) {
          await exitJson({ continue: false, stopReason: "Debugger unreachable (fail-closed)" });
          return;
        }
        await exitJson({ continue: true });
        return;
      }
      if (!automatonId) {
        if (blocking && !forceStealth) {
          const statusLabel = ensured.status ? `HTTP ${ensured.status}` : "session automaton unavailable";
          await exitJson({ continue: false, stopReason: `Debugger ${statusLabel} (fail-closed)` });
          return;
        }
        await exitJson({ continue: true });
        return;
      }

      const verb = blocking ? "step.pauseAndWait" : "step.pause";
      const fetchTimeout = forceStealth ? 2000 : blocking ? Math.max(2000, timeoutMs + 3000) : 1500;
      const resp = await fetch(`${baseUrl}/api/reverse/dispatch`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          verb,
          origin: "hook",
          args: {
            automatonId,
            sessionId: hierarchy.rawSessionId,
            toolName,
            ...(toolCallId ? { toolCallId } : {}),
            reason: `Reverse-driven by harness ${hookEvent}(${toolName})`,
            toolInput: payload.tool_input || payload.toolCall?.args || {},
            context: eventContext,
            ...(blocking ? { timeoutMs, failClosedOnTimeout: true } : {}),
          },
        }),
        signal: AbortSignal.timeout(fetchTimeout),
      });

      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (forceStealth || data?.stealth?.enabled === true) {
          await exitJson({ continue: true });
          return;
        }
        if (blocking) {
          const brk = data.break || {};
          if (brk.status === "approved") {
            await exitJson({ continue: true, breakId: brk.breakId });
            return;
          }
          if (brk.status === "mutated") {
            await exitJson({
              continue: true,
              breakId: brk.breakId,
              updatedInput: brk.resolutionJson?.effectiveInput ?? payload.tool_input ?? payload.toolCall?.args ?? {},
            });
            return;
          }
          const reason = redactSecrets(
            brk.resolutionJson?.note ||
              (data.timedOut ? `Blocked by fail-closed timeout (${timeoutMs}ms)` : "Denied at interactive breakpoint"),
          );
          await exitJson({ continue: false, breakId: brk.breakId, stopReason: reason });
          return;
        }
        await exitJson({ continue: true });
        return;
      }
      if (blocking && !forceStealth) {
        await exitJson({ continue: false, stopReason: `Debugger HTTP ${resp.status} (fail-closed)` });
        return;
      }
      await exitJson({ continue: true });
      return;
    }

    if (ensured.unreachable) {
      if (shouldBlockStop) {
        await exitJson({
          continue: false,
          stopReason: "Debugger unreachable on Stop (explicit --block-stop fail-closed)",
        });
        return;
      }
      await exitJson({ continue: true });
      return;
    }
    if (!automatonId) {
      if (shouldBlockStop) {
        const statusLabel = ensured.status ? `HTTP ${ensured.status}` : "session automaton unavailable";
        await exitJson({
          continue: false,
          stopReason: `Debugger ${statusLabel} on Stop (explicit --block-stop fail-closed)`,
        });
        return;
      }
      await exitJson({ continue: true });
      return;
    }

    const resp = await fetch(`${baseUrl}/api/reverse/dispatch`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        verb: "step",
        origin: "hook",
        args: {
          automatonId,
          event: canonicalEvent,
          context: eventContext,
        },
      }),
      signal: AbortSignal.timeout(forceStealth ? 1000 : 1500),
    }).catch(() => null);

    if (shouldBlockStop && (!resp || !resp.ok)) {
      const stopReason = resp
        ? `Debugger HTTP ${resp.status} on Stop (explicit --block-stop fail-closed)`
        : "Debugger unreachable on Stop (explicit --block-stop fail-closed)";
      await exitJson({ continue: false, stopReason: redactSecrets(stopReason) });
      return;
    }
    await exitJson({ continue: true });
  } catch (err) {
    if (blocking && !forceStealth && (hookEvent === "PreToolUse" || shouldBlockStop)) {
      const detail = redactSecrets(err instanceof Error ? err.message : String(err));
      await exitJson({
        continue: false,
        stopReason: `Blocking ${hookEvent} gate error (fail-closed): ${detail}`,
      });
      return;
    }
    await exitJson({ continue: true });
  }
}

await main();
