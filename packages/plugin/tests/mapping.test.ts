import { describe, expect, test } from "bun:test";
import {
  buildSessionAutomaton,
  compactTimestamp,
  extractSessionId,
  mapOpenCodeEvent,
  normalizeOpenCodeEvent,
  sanitizeSessionId,
  slugify,
} from "../opencode/lib/mapping.ts";

describe("mapping", () => {
  test("builds a deterministic per-session Moore lifecycle automaton", () => {
    const model = buildSessionAutomaton("ses_test_123");
    expect(model.name).toBe("harness-session:opencode-tui:ses_test_123");
    expect(model.naturalLanguage).toContain("Start at IDLE.");
    expect(model.naturalLanguage).toContain("IDLE -> ACTIVE on prompt.");
    expect(model.naturalLanguage).toContain("ACTIVE -> ACTIVE on tool.");
    expect(model.naturalLanguage).toContain("ACTIVE -> IDLE on idle.");
    expect(model.naturalLanguage).toContain("Accept at DONE.");
    expect(buildSessionAutomaton("ses_test_123")).toEqual(model);
  });

  test("maps OpenCode events to Moore step events", () => {
    const base = { eventId: "evt-1", sessionID: "ses_a", tool: null, reason: null, directory: null, timestamp: "2026-12-20T16:20:00.000Z", textPreview: null, payload: {} };
    expect(mapOpenCodeEvent({ ...base, type: "prompt" })?.stepEvent).toBe("prompt");
    expect(mapOpenCodeEvent({ ...base, type: "tool.execute.after", tool: "write" })?.stepEvent).toBe("tool");
    expect(mapOpenCodeEvent({ ...base, type: "session.idle" })?.stepEvent).toBe("idle");
    expect(mapOpenCodeEvent({ ...base, type: "session.complete" })?.stepEvent).toBe("complete");
    const manual = mapOpenCodeEvent({ ...base, type: "manual.capture", reason: "manual-test" });
    expect(manual?.stepEvent).toBeNull();
    expect(manual?.change).toBe(true);
    expect(mapOpenCodeEvent({ ...base, type: "unknown.event" })).toBeNull();
  });

  test("normalizes and sanitizes session IDs and input", () => {
    expect(sanitizeSessionId("ses_abc/def ghi")).toBe("ses_abc_def_ghi");
    expect(sanitizeSessionId("")).toBe("unknown");
    expect(sanitizeSessionId(null)).toBe("unknown");
    expect(sanitizeSessionId("CON")).toBe("session_CON");
    expect(sanitizeSessionId("com1")).toBe("session_com1");
    expect(slugify("Write File!")).toBe("write-file");
    expect(slugify("***", "event")).toBe("event");
    const normalized = normalizeOpenCodeEvent(
      { type: "tool.execute.after", sessionID: "ses_abc/def", tool: "write", text: "a\nb", payload: { x: 1 } },
      new Date("2026-12-20T16:20:00.000Z"),
    );
    expect(normalized.sessionID).toBe("ses_abc_def");
    expect(normalized.tool).toBe("write");
    expect(normalized.eventId).toMatch(/^evt-/);
    expect(normalized.textPreview).toBe("a b");
    expect(normalized.textRaw).toBe("a\nb");
    expect(normalized.timestamp).toBe("2026-12-20T16:20:00.000Z");
    expect(compactTimestamp(normalized.timestamp)).toBe("20261220-162000000");
  });

  test("extracts session IDs from common OpenCode hook shapes", () => {
    expect(extractSessionId({ sessionID: "ses_1" })).toBe("ses_1");
    expect(extractSessionId({ properties: { sessionID: "ses_2" } })).toBe("ses_2");
    expect(extractSessionId({ info: { sessionID: "ses_3" } })).toBe("ses_3");
    expect(extractSessionId({ path: { id: "ses_4" } })).toBe("ses_4");
    expect(extractSessionId({ id: "ses_5" })).toBe("ses_5");
    expect(extractSessionId({ id: "msg_5" })).toBeNull();
    expect(extractSessionId({ info: { id: "ses_6" } })).toBe("ses_6");
    expect(extractSessionId({ info: { id: "msg_6" } })).toBeNull();
  });
});
