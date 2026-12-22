import { describe, expect, test } from "bun:test";
import {
  deleteJsoncProperty,
  getJsoncValue,
  parseJsoncValue,
  setJsoncValue,
} from "../src/jsonc-patch.ts";

describe("installer-core jsonc-patch", () => {
  test("safe-merges into plain JSON preserving unrelated keys", () => {
    const input = JSON.stringify({ existing: true, nested: { keep: 1 } }, null, 2) + "\n";
    const out = setJsoncValue(input, ["nested", "added"], { enabled: true });
    expect(parseJsoncValue(out)).toEqual({ existing: true, nested: { keep: 1, added: { enabled: true } } });
    expect(getJsoncValue(out, ["nested", "added", "enabled"])).toBe(true);
  });

  test("safe-merges into JSONC preserving comments and trailing commas idempotently", () => {
    const text = `{
  // keep this comment
  "features": { "hooks": false, },
  "unrelated": [1, 2, 3,],
}`;
    const patched = setJsoncValue(text, ["features", "hooks"], true);
    const parsed = parseJsoncValue(patched) as { features: { hooks: boolean }; unrelated: number[] };
    expect(parsed.features.hooks).toBe(true);
    expect(parsed.unrelated).toEqual([1, 2, 3]);
    expect(patched).toContain("// keep this comment");
    expect(setJsoncValue(patched, ["features", "hooks"], true)).toBe(patched);
  });

  test("removes managed keys without disturbing siblings", () => {
    const text = `{\n  "mcp": {\n    "servers": {\n      "gobp": { "type": "local" },\n      "other": { "type": "local" }\n    }\n  }\n}\n`;
    const out = deleteJsoncProperty(text, ["mcp", "servers", "gobp"]);
    const parsed = parseJsoncValue(out) as { mcp: { servers: Record<string, unknown> } };
    expect(parsed.mcp.servers.gobp).toBeUndefined();
    expect(parsed.mcp.servers.other).toEqual({ type: "local" });
  });
});
