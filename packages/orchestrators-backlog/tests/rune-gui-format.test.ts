import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const FORMAT_PATH = path.join(ROOT, "gui", "format.js");

function loadFormat(): any {
  const source = fs.readFileSync(FORMAT_PATH, "utf8");
  const module = { exports: {} as any };
  const requireStub = (id: string) => {
    throw new Error(`Unexpected require("${id}") from format.js`);
  };
  const fn = new Function("require", "module", "exports", source);
  fn(requireStub, module, module.exports);
  return module.exports;
}

const format = loadFormat();

// Realistic same-batch session IDs from the user-reported defect: every one of
// these starts with the shared 8-character prefix `ses_d69f`.
const COLLIDING_BATCH = [
  "ses_d69fd8b2AAAA1111",
  "ses_d69fd7bdBBBB2222",
  "ses_d69fd6cdCCCC3333",
  "ses_d69fd5f2DDDD4444",
  "ses_d69fb2ebEEEE5555",
  "ses_d69f6ca7FFFF6666",
];

describe("gui/format.js shortId", () => {
  test("T4-AC5: ses_d69fAAAA1111 / ses_d69fBBBB2222 / ses_d69fCCCC3333 are non-empty and pairwise distinct", () => {
    const ids = ["ses_d69fAAAA1111", "ses_d69fBBBB2222", "ses_d69fCCCC3333"];
    const shorts = ids.map((id) => format.shortId(id));
    for (const s of shorts) {
      expect(typeof s).toBe("string");
      expect(s.length).toBeGreaterThan(0);
      expect(s).not.toBe("ses_d69f");
    }
    expect(new Set(shorts).size).toBe(3);
    expect(shorts[0]).not.toBe(shorts[1]);
    expect(shorts[0]).not.toBe(shorts[2]);
    expect(shorts[1]).not.toBe(shorts[2]);
    for (const s of shorts) {
      expect(s).toContain("…");
      // Suffix characters remain visible, not just the shared prefix.
      expect(s).toMatch(/1111|2222|3333/);
    }
  });

  test("colliding ses_d69f batch produces pairwise distinct labels", () => {
    const shorts = COLLIDING_BATCH.map((id) => format.shortId(id));
    expect(new Set(shorts).size).toBe(COLLIDING_BATCH.length);
    for (let i = 0; i < shorts.length; i++) {
      const short = shorts[i]!;
      const full = COLLIDING_BATCH[i]!;
      expect(short.length).toBeGreaterThan(0);
      expect(short).not.toBe("ses_d69f");
      expect(short).not.toBe(full.slice(0, 8));
      expect(short).toContain("…");
      // Output stays compact and bounded.
      expect(short.length).toBeLessThanOrEqual(12);
    }
  });

  test("same head and same tail still differ via the deterministic hash", () => {
    const a = format.shortId("ses_d69fAAAA1111");
    const b = format.shortId("ses_d69fBBBB1111");
    expect(a).not.toBe(b);
  });

  test("is deterministic and does not mutate its input or drop the full ID", () => {
    const full = "ses_d69fd8b2AAAA1111";
    const node: any = { conversationId: full, role: "L1" };
    const first = format.shortId(node.conversationId);
    const second = format.shortId(node.conversationId);
    expect(first).toBe(second);
    expect(node.conversationId).toBe(full);
    expect(first).not.toBe(full);
    // Callers can still render the full conversation ID in the detail view.
    expect(String(node.conversationId)).toBe("ses_d69fd8b2AAAA1111");
  });

  test("never relies on the old prefix-only slice(0, 8)", () => {
    const source = fs.readFileSync(FORMAT_PATH, "utf8");
    expect(source).not.toMatch(/return text\.slice\(0,\s*n\);/);
    for (const id of COLLIDING_BATCH) {
      expect(format.shortId(id)).not.toBe(id.slice(0, 8));
    }
    // The defected batch all rendered as ses_d69f before the fix.
    expect(format.shortId("ses_d69fAAAA1111")).not.toBe("ses_d69f");
  });

  test("handles empty, null, undefined, whitespace, and numeric inputs", () => {
    expect(format.shortId("")).toBe("");
    expect(format.shortId(null)).toBe("");
    expect(format.shortId(undefined)).toBe("");
    expect(format.shortId("   ")).toBe("");
    expect(format.shortId("\t\n ")).toBe("");
    const numeric = format.shortId(123456789012345);
    expect(numeric).toContain("…");
    expect(numeric.startsWith("1234")).toBe(true);
    expect(format.shortId(42)).toBe("42");
    expect(format.shortId({ toString: () => "ses_d69fOBJECT" })).toContain("…");
  });

  test("short inputs are returned verbatim", () => {
    expect(format.shortId("abc")).toBe("abc");
    expect(format.shortId("ses_d69f")).toBe("ses_d69f");
    expect(format.shortId("abcdef123456")).toBe("abcdef123456");
  });

  test("explicit length arguments produce bounded output, including tiny lengths", () => {
    const id = "abcdef1234567890";
    expect(format.shortId(id, 4)).toBe("abc…");
    expect(format.shortId(id, 1)).toBe("…");
    expect(format.shortId(id, 0)).toBe(format.shortId(id));
    expect(format.shortId(id, -5)).toBe(format.shortId(id));
    const n8 = format.shortId(id, 8);
    expect(n8.length).toBe(8);
    expect(n8).toContain("…");
    const long = "abcdef1234567890abcdef1234567890ABCDEF12";
    for (const n of [5, 6, 7, 8, 9, 10, 12, 16, 24]) {
      expect(format.shortId(long, n).length).toBe(n);
    }
  });

  test("very long IDs and unicode/punctuation stay distinct and non-empty", () => {
    const longA = "ses_" + "a".repeat(500) + "END1";
    const longB = "ses_" + "a".repeat(500) + "END2";
    expect(format.shortId(longA)).not.toBe(format.shortId(longB));
    expect(format.shortId(longA).length).toBe(12);

    const exotic = [
      "<>&\"'",
      "ses_<script>alert(1)</script>",
      "ses_日本語セッション一",
      "ses_emoji_🚀_🔥",
      "ses_.!@#$%^&*()_+-=[]{}|;:,./<>?",
      "  ses_ d69f padded  ",
    ];
    const shorts = exotic.map((id) => format.shortId(id));
    for (const s of shorts) {
      expect(typeof s).toBe("string");
      expect(s.length).toBeGreaterThan(0);
    }
    expect(format.shortId("ses_<script>alert(1)</script>")).toBe(
      format.shortId("ses_<script>alert(1)</script>")
    );
    expect(format.shortId("ses_日本語セッション一")).not.toBe(format.shortId("ses_日本語セッション二"));
    // HTML-special strings are returned as plain text; no markup is synthesized.
    expect(format.shortId("<>&\"'")).toBe("<>&\"'");
  });

  test("distinctShortIds deterministically disambiguates residual collisions", () => {
    const dup = "ses_d69fAAAA1111";
    const ids = [dup, dup, "ses_d69fBBBB2222"];
    const first = format.distinctShortIds(ids);
    const second = format.distinctShortIds(ids);
    expect(first).toEqual(second);
    expect(new Set(first).size).toBe(3);
    expect(first[0]).toBe(format.shortId(dup));
    expect(first[1]).toBe(format.shortId(dup) + "-2");
    expect(format.distinctShortIds([])).toEqual([]);
    expect(format.distinctShortIds(null as any)).toEqual([]);
    const custom = format.distinctShortIds(["aaaa1111bbbb", "aaaa1111cccc"], 8);
    expect(new Set(custom).size).toBe(2);
  });
});

describe("gui/format.js optional tree / active-idle helpers", () => {
  test("isActiveNode and partitionAgents separate running nodes from idle history", () => {
    const rows = [
      { node: { conversationId: "root", status: "running", liveStatus: "running" }, depth: 0 },
      { node: { conversationId: "old", status: "idle", liveStatus: "idle" }, depth: 1 },
      { node: { conversationId: "live-fallback", status: "running" }, depth: 1 },
      { node: { conversationId: "killed", status: "killed", liveStatus: "killed" }, depth: 1 },
    ];
    expect(format.isActiveNode(rows[0]!.node)).toBe(true);
    expect(format.isActiveNode(rows[1]!.node)).toBe(false);
    expect(format.isActiveNode(rows[2]!.node)).toBe(true);
    expect(format.isActiveNode(null)).toBe(false);
    const groups = format.partitionAgents(rows);
    expect(groups.active.map((r: any) => r.node.conversationId)).toEqual(["root", "live-fallback"]);
    expect(groups.idle.map((r: any) => r.node.conversationId)).toEqual(["old", "killed"]);
    expect(format.partitionAgents(null as any)).toEqual({ active: [], idle: [] });
  });

  test("depthCue returns no cue for roots and a bounded connector for nested rows", () => {
    expect(format.depthCue(0)).toBe("");
    expect(format.depthCue(null)).toBe("");
    expect(format.depthCue(1)).toBe("└─ ");
    expect(format.depthCue(2)).toBe("  └─ ");
    expect(format.depthCue(100)).toBe(format.depthCue(16));
  });

  test("format.js stays CommonJS with no Node builtins", () => {
    const source = fs.readFileSync(FORMAT_PATH, "utf8");
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/^\s*export\s/m);
    expect(source).not.toMatch(/require\(\s*["'](node:|fs|path|os|child_process|http|https|net)/);
    expect(source).toContain("module.exports");
  });
});
