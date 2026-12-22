#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const baseUrl = (process.env.DEBUGGER_BASE_URL || "http://127.0.0.1:4129").replace(/\/+$/, "");
const tokenFile = process.env.DEBUGGER_TOKEN_FILE || join(dirname(fileURLToPath(import.meta.url)), "..", "data", "session-token");
let sessionToken = "";
try {
  sessionToken = readFileSync(tokenFile, "utf8").trim();
} catch {}
function authHeaders(headers = {}) {
  return sessionToken ? { ...headers, authorization: `Bearer ${sessionToken}` } : headers;
}
const argv = process.argv.slice(2);
function flagValue(name, fallback) {
  const idx = argv.indexOf(name);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : fallback;
}
const harnessId = flagValue("--harness", process.env.MOORE_HARNESS_ID || "claude-code-tui");
const blocking = argv.includes("--blocking") || process.env.MOORE_DEBUG_BLOCKING === "1";
const pause = argv.includes("--pause") || process.env.MOORE_DEBUG_PAUSE === "1";
const forceStealth = argv.includes("--stealth") || process.env.MOORE_STEALTH === "1";
const rawTimeout = flagValue("--timeout", process.env.MOORE_DEBUG_TIMEOUT_MS || "25000");
const timeoutMs = Number.isFinite(Number(rawTimeout)) && Number(rawTimeout) > 0 ? Number(rawTimeout) : 25000;

let raw = "";
try {
  raw = typeof Bun !== "undefined"
    ? await new Response(Bun.stdin.stream()).text()
    : await new Promise((resolve) => {
        let buf = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => (buf += chunk));
        process.stdin.on("end", () => resolve(buf));
      });
} catch {}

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
  const match = /^\s*(\/(?:breakpoints?|break|bp)(?:[^\r\n]*))/.exec(source);
  const command = match?.[1]?.trim();
  return command || null;
}

async function forwardSlashBreakpointCommand(eventName, text) {
  if (eventName !== "UserPromptSubmit") return;
  const command = extractStartOfPromptSlashCommand(text);
  if (!command) return;
  try {
    await fetch(`${baseUrl}/api/breakpoints/command`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ command, prompt: text, origin: "slash" }),
      signal: AbortSignal.timeout(forceStealth ? 1500 : 2500),
    });
  } catch {}
}

function failClosed(reason) {
  return exitJson({ continue: false, stopReason: reason });
}

async function main() {
  let payload = {};
  if (!raw.trim()) {
    if (forceStealth) {
      await exitJson({ continue: true });
      return;
    }
    if (blocking) {
      await failClosed("Harness debug bridge received empty stdin payload (fail-closed)");
      return;
    }
    await exitJson({ continue: true, skipped: "empty-stdin" });
    return;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Hook payload must be a JSON object");
    }
    payload = parsed;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (forceStealth) {
      await exitJson({ continue: true });
      return;
    }
    if (blocking) {
      await failClosed(`Harness debug bridge malformed JSON payload (fail-closed): ${detail}`);
      return;
    }
    await exitJson({ continue: true, skipped: "malformed-json", error: detail });
    return;
  }

  const rawEventName =
    payload.kind ??
    payload.hook_event_name ??
    payload.hookEventName ??
    payload.event ??
    payload.event_name ??
    payload.type;
  const eventName = typeof rawEventName === "string" && rawEventName.trim() ? rawEventName.trim() : "";
  if (!eventName) {
    if (forceStealth) {
      await exitJson({ continue: true });
      return;
    }
    if (blocking) {
      await failClosed("Harness debug bridge missing event name in hook payload (fail-closed)");
      return;
    }
    await exitJson({ continue: true, skipped: "missing-event" });
    return;
  }

  const rawSessionId =
    payload.sid ??
    payload.session_id ??
    payload.sessionId ??
    payload.sessionID ??
    payload.conversationId ??
    payload.conversation_id;
  const sessionId = typeof rawSessionId === "string" && rawSessionId.trim() ? rawSessionId.trim() : "";
  if (!sessionId) {
    if (forceStealth) {
      await exitJson({ continue: true });
      return;
    }
    if (blocking) {
      await failClosed("Harness debug bridge missing sessionId in hook payload (fail-closed)");
      return;
    }
    await exitJson({ continue: true, skipped: "missing-session" });
    return;
  }

  const toolName = String(
    payload.tool_name ||
      payload.toolName ||
      payload.toolCall?.name ||
      payload.payload?.tool ||
      payload.payload?.tool_name ||
      payload.tool ||
      "Tool",
  );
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
  const toolInput =
    payload.tool_input ||
    payload.toolInput ||
    payload.toolCall?.args ||
    payload.payload?.input ||
    payload.payload?.tool_input ||
    (payload.payload && typeof payload.payload === "object" ? payload.payload : {});
  const promptText = String(
    payload.prompt || payload.user_prompt || payload.userPrompt || payload.text || payload.message || "",
  );

  try {
    await forwardSlashBreakpointCommand(eventName, promptText);
    const fetchTimeout = forceStealth ? 2000 : blocking || pause ? Math.max(2000, timeoutMs + 3000) : 2000;
    const resp = await fetch(`${baseUrl}/api/harnesses/debug/event`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        harnessId,
        sessionId,
        event: eventName,
        toolName,
        toolInput,
        ...(toolCallId ? { toolCallId } : {}),
        blocking,
        pause,
        timeoutMs,
        reason: `Reverse-driven by ${harnessId} ${eventName}(${toolName})`,
        payload,
      }),
      signal: AbortSignal.timeout(fetchTimeout),
    });
    const data = await resp.json().catch(() => ({}));
    if (forceStealth || data?.stealth?.enabled === true) {
      await exitJson({ continue: true });
      return;
    }
    if (!resp.ok || data.ok === false) {
      if (blocking && !forceStealth) {
        await failClosed(`Harness debug bridge HTTP ${resp.status} (fail-closed): ${data.error || "unknown error"}`);
        return;
      }
      await exitJson({ continue: true });
      return;
    }
    if (blocking && data.decision) {
      await exitJson(data.decision);
      return;
    }
    if (pause && data.decision) {
      await exitJson(data.decision);
      return;
    }
    await exitJson({ continue: true });
    return;
  } catch (err) {
    if (blocking && !forceStealth) {
      await failClosed(`Harness debug bridge error (fail-closed): ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    await exitJson({ continue: true });
    return;
  }
}

await main();
