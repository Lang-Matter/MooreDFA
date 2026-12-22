import { describe, expect, test } from "bun:test";
import { mergeTomlSections, TomlMergeError } from "../src/toml-merge.ts";

describe("installer-core toml-merge", () => {
  test("updates existing keys and preserves unrelated sections and comments", () => {
    const input = `# global comment
[features]
existing = true
hooks = false # toggle me

[other]
x = 1
`;
    const out = mergeTomlSections(input, [{ section: "features", key: "hooks", value: true }]);
    expect(out).toContain("# global comment");
    expect(out).toContain("existing = true");
    expect(out).toContain("hooks = true");
    expect(out).toContain("[other]\nx = 1");
  });

  test("adds missing keys and plugins.* sections idempotently", () => {
    const input = `[features]\nhooks = false\n`;
    const patches = [
      { section: "features", key: "hooks", value: true },
      { section: 'plugins."orchestrator-backlog@marketplace"', key: "enabled", value: true },
    ];
    const once = mergeTomlSections(input, patches);
    expect(once).toContain("hooks = true");
    expect(once).toContain('[plugins."orchestrator-backlog@marketplace"]\nenabled = true');
    expect(mergeTomlSections(once, patches)).toBe(once);
  });

  test("creates sections in empty config and preserves CRLF", () => {
    const created = mergeTomlSections("", [{ section: "features", key: "hooks", value: true }]);
    expect(created).toBe("[features]\nhooks = true\n");

    const crlf = "[features]\r\nhooks = false\r\n";
    const out = mergeTomlSections(crlf, [{ section: "features", key: "hooks", value: true }]);
    expect(out).toBe("[features]\r\nhooks = true\r\n");
  });

  test("formats string values safely and rejects invalid patches", () => {
    const out = mergeTomlSections("[features]\n", [{ section: "features", key: "note", value: 'a "quoted" value' }]);
    expect(out).toContain('note = "a \\"quoted\\" value"');
    expect(() => mergeTomlSections("", [{ section: "", key: "x", value: true }])).toThrow(TomlMergeError);
    expect(() => mergeTomlSections("", [{ section: "features", key: "x", value: Number.NaN }])).toThrow(TomlMergeError);
  });
});
