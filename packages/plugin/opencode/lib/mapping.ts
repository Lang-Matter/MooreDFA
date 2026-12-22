/**
 * Deterministic mapping from OpenCode v2 hook events to the Moore Automaton
 * session-lifecycle model and reverse-drive verbs.
 */
import { redactSecrets } from "./redact.ts";

export interface OpenCodeEventInput {
  type?: unknown;
  sessionID?: unknown;
  tool?: unknown;
  reason?: unknown;
  text?: unknown;
  payload?: unknown;
  directory?: unknown;
  timestamp?: unknown;
  eventId?: unknown;
}

export interface NormalizedOpenCodeEvent {
  eventId: string;
  type: string;
  sessionID: string;
  tool: string | null;
  reason: string | null;
  directory: string | null;
  timestamp: string;
  textPreview: string | null;
  textRaw: string | null;
  payload: Record<string, unknown>;
}

export interface EventMapping {
  /** Event name sent to Moore reverse-drive `step`; null means capture-only. */
  stepEvent: string | null;
  /** Whether this event represents a change that should produce a screenshot. */
  change: boolean;
  label: string;
}

export const SESSION_AUTOMATON_HARNESS = "opencode-tui";
export const SESSION_AUTOMATON_PREFIX = `harness-session:${SESSION_AUTOMATON_HARNESS}:`;
const MAX_RAW_TEXT_CHARS = 16_384;

/** Moore (finite-state transducer) lifecycle model compiled per OpenCode session. */
export function buildSessionAutomaton(sessionID: string): { name: string; naturalLanguage: string } {
  const safe = sanitizeSessionId(sessionID);
  return {
    name: `${SESSION_AUTOMATON_PREFIX}${safe}`,
    naturalLanguage: [
      "Start at IDLE.",
      "IDLE -> ACTIVE on prompt.",
      "ACTIVE -> ACTIVE on prompt.",
      "ACTIVE -> ACTIVE on tool.",
      "ACTIVE -> IDLE on idle.",
      "IDLE -> IDLE on idle.",
      "ACTIVE -> DONE on complete.",
      "Accept at DONE.",
    ].join("\n"),
  };
}

export function mapOpenCodeEvent(event: NormalizedOpenCodeEvent): EventMapping | null {
  switch (event.type) {
    case "prompt":
      return { stepEvent: "prompt", change: true, label: "prompt" };
    case "tool.execute.after":
    case "tool":
      return { stepEvent: "tool", change: true, label: event.tool || "tool" };
    case "session.idle":
    case "idle":
      return { stepEvent: "idle", change: true, label: "idle" };
    case "session.complete":
    case "complete":
      return { stepEvent: "complete", change: true, label: "complete" };
    case "manual.capture":
      return { stepEvent: null, change: true, label: event.reason || "manual" };
    default:
      return null;
  }
}

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeSessionId(raw: unknown): string {
  if (typeof raw !== "string") return "unknown";
  const trimmed = raw.trim();
  if (!trimmed) return "unknown";
  let clean = trimmed.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 96);
  if (!clean) return "unknown";
  if (WINDOWS_RESERVED_NAME_RE.test(clean)) clean = `session_${clean}`;
  return clean;
}

export function slugify(raw: unknown, fallback = "event"): string {
  const s = typeof raw === "string" ? raw : "";
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || fallback;
}

export function extractSessionId(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const e = event as Record<string, any>;
  const sesPrefixed = (value: unknown): string | undefined =>
    typeof value === "string" && value.startsWith("ses_") ? value : undefined;
  const candidates = [
    e.sessionID,
    e.sessionId,
    e.session_id,
    e.session?.id,
    e.info?.sessionID,
    sesPrefixed(e.info?.id),
    e.properties?.sessionID,
    e.properties?.sessionId,
    e.property?.sessionID,
    e.path?.id,
    sesPrefixed(e.id),
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.length > 0) return c;
  }
  return null;
}

export function normalizeOpenCodeEvent(input: OpenCodeEventInput, now = new Date()): NormalizedOpenCodeEvent {
  const type = typeof input.type === "string" && input.type.trim() ? input.type.trim() : "unknown";
  const sessionID = sanitizeSessionId(input.sessionID);
  const tool = typeof input.tool === "string" && input.tool.trim() ? input.tool.trim() : null;
  const reason = typeof input.reason === "string" && input.reason.trim() ? input.reason.trim() : null;
  const directory = typeof input.directory === "string" && input.directory.trim() ? input.directory.trim() : null;
  const rawText = typeof input.text === "string" ? redactSecrets(input.text) : "";
  const timestamp =
    typeof input.timestamp === "string" && !Number.isNaN(Date.parse(input.timestamp))
      ? new Date(input.timestamp).toISOString()
      : now.toISOString();
  return {
    eventId:
      typeof input.eventId === "string" && input.eventId.trim()
        ? input.eventId.trim()
        : `evt-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    type,
    sessionID,
    tool,
    reason,
    directory,
    timestamp,
    textPreview: rawText ? rawText.replace(/\s+/g, " ").slice(0, 160) : null,
    textRaw: rawText ? rawText.slice(0, MAX_RAW_TEXT_CHARS) : null,
    payload: input.payload && typeof input.payload === "object" ? (input.payload as Record<string, unknown>) : {},
  };
}

export function compactTimestamp(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(
    d.getUTCMinutes(),
  )}${pad(d.getUTCSeconds())}${pad(d.getUTCMilliseconds(), 3)}`;
}
