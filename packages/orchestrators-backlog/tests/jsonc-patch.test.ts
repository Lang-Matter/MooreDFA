import { describe, expect, test } from "bun:test";
import {
  deepEqualJsonc,
  deleteJsoncProperty,
  getJsoncValue,
  JsoncParseError,
  parseJsonc,
  parseJsoncValue,
  setJsoncValue,
} from "../scripts/lib/jsonc-patch.ts";

describe("minimal JSONC parser/patcher", () => {
  test("parses comments, trailing commas, escaped strings, and rejects malformed docs", () => {
    const text = `{
      // line comment
      "a": 1, /* block */
      "b": [1, 2, 3,],
      "c": { "nested": "va\\"lue", "t": true, "n": null },
    }`;
    const value = parseJsoncValue(text) as Record<string, unknown>;
    expect(value.a).toBe(1);
    expect(value.b).toEqual([1, 2, 3]);
    expect((value.c as Record<string, unknown>).nested).toBe('va"lue');
    expect(deepEqualJsonc(value, parseJsoncValue(text))).toBe(true);

    expect(() => parseJsonc("{ not json")).toThrow(JsoncParseError);
    expect(() => parseJsonc('{"a": 1,,}')).toThrow(JsoncParseError);
    expect(() => parseJsonc('{"a": "unterminated}')).toThrow(JsoncParseError);
    expect(() => parseJsonc("/* unterminated")).toThrow(JsoncParseError);
    expect(() => parseJsonc("[1] trailing")).toThrow(JsoncParseError);
    expect(() => parseJsonc("")).toThrow(JsoncParseError);
  });

  test("setJsoncValue creates nested objects in an empty config with clean indentation", () => {
    const out = setJsoncValue("{}\n", ["mcp", "servers", "gobp"], {
      type: "local",
      command: ["bun", "C:\\dir with space\\server.mjs"],
      environment: { DO_NOT_TRACK: "1" },
      disabled: false,
    });
    const parsed = parseJsoncValue(out) as { mcp: { servers: { gobp: Record<string, unknown> } } };
    expect(parsed.mcp.servers.gobp.type).toBe("local");
    expect(parsed.mcp.servers.gobp.command).toEqual(["bun", "C:\\dir with space\\server.mjs"]);
    expect(out).toContain('"servers"');
    expect(out).not.toContain("{\"{");
  });

  test("setJsoncValue preserves comments, unrelated keys, legacy mcp entries, and updates only the target", () => {
    const text = `{
  // top comment stays
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["./plugins/oma/oma.ts"], // legacy plugin key
  "mcp": {
    // serena is legacy-shaped and must survive
    "serena": {
      "type": "local",
      "command": ["oma", "bridge"],
      "enabled": true
    }
  },
  "experimental": {
    "mcp_apps": false, // flip me
    "other_flag": true
  },
  "agents": {
    "title": { "model": "openrouter/model" }
  }
}
`;
    let out = setJsoncValue(text, ["mcp", "servers", "gobp"], {
      type: "local",
      command: ["bun", "server.mjs"],
      environment: { DO_NOT_TRACK: "1" },
      disabled: false,
      codemode: false,
      protocol: "legacy",
    });
    out = setJsoncValue(out, ["experimental", "mcp_apps"], true);

    expect(out).toContain("// top comment stays");
    expect(out).toContain("// legacy plugin key");
    expect(out).toContain("// serena is legacy-shaped and must survive");
    expect(out).toContain("// flip me");
    expect(out).toContain('"$schema": "https://opencode.ai/config.json"');
    expect(out).toContain('"plugin": ["./plugins/oma/oma.ts"]');

    const parsed = parseJsoncValue(out) as any;
    expect(parsed.mcp.serena).toEqual({ type: "local", command: ["oma", "bridge"], enabled: true });
    expect(parsed.mcp.servers.gobp.command).toEqual(["bun", "server.mjs"]);
    expect(parsed.experimental.mcp_apps).toBe(true);
    expect(parsed.experimental.other_flag).toBe(true);
    expect(parsed.agents.title.model).toBe("openrouter/model");
    expect(getJsoncValue(out, ["mcp", "servers", "gobp", "protocol"])).toBe("legacy");

    // Setting the same value again is byte-identical (idempotent).
    const again = setJsoncValue(out, ["experimental", "mcp_apps"], true);
    expect(again).toBe(out);
  });

  test("setJsoncValue handles trailing commas, comments before closing braces, inline objects, and CRLF", () => {
    const withTrailingComma = `{\r\n  // keep\r\n  "existing": true,\r\n}\r\n`;
    const out1 = setJsoncValue(withTrailingComma, ["mcp", "servers", "gobp"], { type: "local", command: ["bun"] });
    expect(out1).toContain("\r\n");
    const parsed1 = parseJsoncValue(out1) as any;
    expect(parsed1.existing).toBe(true);
    expect(parsed1.mcp.servers.gobp.type).toBe("local");
    expect(out1).toContain("// keep");

    const inline = `{"experimental": {}}`;
    const out2 = setJsoncValue(inline, ["experimental", "mcp_apps"], true);
    expect(parseJsoncValue(out2)).toEqual({ experimental: { mcp_apps: true } });

    const nonObjectSection = `{ "mcp": "oops" }`;
    const out3 = setJsoncValue(nonObjectSection, ["mcp", "servers", "gobp"], { type: "local" });
    expect((parseJsoncValue(out3) as any).mcp.servers.gobp.type).toBe("local");

    const commentOnly = `{\n  // note inside empty object\n}`;
    const out4 = setJsoncValue(commentOnly, ["a"], 1);
    expect(parseJsoncValue(out4)).toEqual({ a: 1 });
    expect(out4).toContain("// note inside empty object");
  });

  test("deleteJsoncProperty removes first, middle, last, and only properties while preserving comments", () => {
    const text = `{
  // keep header
  "a": 1,
  "b": 2,
  "c": 3
}`;
    const noFirst = deleteJsoncProperty(text, ["a"]);
    expect(parseJsoncValue(noFirst)).toEqual({ b: 2, c: 3 });
    expect(noFirst).toContain("// keep header");

    const noMiddle = deleteJsoncProperty(text, ["b"]);
    expect(parseJsoncValue(noMiddle)).toEqual({ a: 1, c: 3 });

    const noLast = deleteJsoncProperty(text, ["c"]);
    expect(parseJsoncValue(noLast)).toEqual({ a: 1, b: 2 });

    const single = `{\n  "only": 1\n}`;
    expect(parseJsoncValue(deleteJsoncProperty(single, ["only"]))).toEqual({});

    const inline = `{"a":1,"b":2}`;
    expect(parseJsoncValue(deleteJsoncProperty(inline, ["a"]))).toEqual({ b: 2 });
    expect(parseJsoncValue(deleteJsoncProperty(inline, ["b"]))).toEqual({ a: 1 });

    const nested = `{
  "mcp": {
    "servers": {
      "gobp": { "type": "local" },
      "other": { "type": "local" }
    }
  },
  "experimental": { "mcp_apps": true }
}`;
    const removed = deleteJsoncProperty(nested, ["mcp", "servers", "gobp"]);
    const parsed = parseJsoncValue(removed) as any;
    expect(parsed.mcp.servers.gobp).toBeUndefined();
    expect(parsed.mcp.servers.other).toEqual({ type: "local" });
    expect(parsed.experimental.mcp_apps).toBe(true);

    // Missing paths are a no-op.
    expect(deleteJsoncProperty(removed, ["mcp", "servers", "missing"])).toBe(removed);
  });
});
