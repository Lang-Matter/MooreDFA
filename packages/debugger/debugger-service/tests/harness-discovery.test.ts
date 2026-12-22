import { describe, expect, test } from "bun:test";
import { HARNESS_CATALOG } from "../src/harness-discovery.ts";

describe("harness discovery catalog", () => {
  test("covers required supported harnesses with unique ids", () => {
    const ids = HARNESS_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of [
      "opencode-tui",
      "opencode-gui",
      "opencode-server",
      "claude-code-tui",
      "claude-gui",
      "codex-tui",
      "codex-gui",
      "oh-my-openagent",
      "oh-my-openagent-desktop",
      "oh-my-claudecode",
      "oh-my-codex",
      "antigravity-gui",
      "antigravity-tui",
    ]) {
      expect(ids).toContain(id);
    }
  });

  test("marks unsupported agentic harnesses for red highlighting", () => {
    const unsupported = HARNESS_CATALOG.filter((entry) => !entry.supported).map((entry) => entry.id);
    expect(unsupported).toEqual(expect.arrayContaining(["copilot-cli", "cursor", "gemini-cli", "aider"]));
    for (const entry of HARNESS_CATALOG) {
      expect(entry.supportReason.length).toBeGreaterThan(0);
      expect(Array.isArray(entry.debugCapabilities)).toBe(true);
    }
  });
});
