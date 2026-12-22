import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REVIEW_POLICY_PRESETS, ReviewSettingsStore } from "../src/review-settings-store.ts";

const UI_DIR = join(import.meta.dir, "..", "ui");
const MAIN_SOURCE = readFileSync(join(UI_DIR, "main.ts"), "utf8");
const STYLES_SOURCE = readFileSync(join(UI_DIR, "styles.css"), "utf8");

describe("C2A-01 obsolete presets/reviewers removed and policy validation hardened", () => {
  test("UI exposes only Fast 3-Pass/Custom presets and single rigorous reviewer defaults", () => {
    expect(MAIN_SOURCE).not.toContain("trinity-8-12");
    expect(MAIN_SOURCE).not.toContain("frontier-11-15");
    expect(MAIN_SOURCE).not.toContain("Trinity 8");
    expect(MAIN_SOURCE).not.toContain("Frontier 11");
    expect(MAIN_SOURCE).not.toContain("qa-reviewer#1");
    expect(MAIN_SOURCE).not.toContain("qa-reviewer#3B-xhigh");
  });

  test("policy validation rejects Min > Max and does not silently clamp negatives", () => {
    expect(MAIN_SOURCE).toContain("Min rounds cannot exceed Max rounds.");
    expect(MAIN_SOURCE).not.toContain("num = Math.min(opts.max, Math.max(opts.min, num));");
    expect(MAIN_SOURCE).toContain('intInRange(draft.ralphLoop.minRounds, 0, 50, "Min rounds")');
  });

  test("backend preset registry only ships fast-3-pass and rejects removed presets", async () => {
    expect(Object.keys(REVIEW_POLICY_PRESETS).sort()).toEqual(["fast-3-pass"]);
    const dir = mkdtempSync(join(tmpdir(), "c2a-presets-"));
    try {
      const store = new ReviewSettingsStore(dir, [dir]);
      await expect(
        store.upsertScope({ scopeType: "session", scopeId: "10000000-0000-4000-8000-000000000001", preset: "trinity-8-12" as never }),
      ).rejects.toThrow(/preset/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("C2A-03 Copy Prompt tonal button contrast", () => {
  test("Copy Prompt is not styled as aria-disabled and tonal colors meet WCAG AA", () => {
    const sendClassIdx = MAIN_SOURCE.indexOf("const sendClass = confirmingResend");
    const snippet = MAIN_SOURCE.slice(sendClassIdx, MAIN_SOURCE.indexOf("sendBtn.addEventListener", sendClassIdx));
    expect(snippet).not.toContain("ariaDisabled: !canMessage()");
    expect(STYLES_SOURCE).toContain(".gobp-btn.tonal {");
    expect(STYLES_SOURCE).toContain("color: var(--fg-info);");
  });
});

describe("#160 responsive threads strip and flattened nested chrome", () => {
  test("mobile layout wraps Threads strip to its own full-width row", () => {
    const mobileIdx = STYLES_SOURCE.indexOf("@media (max-width: 420px)");
    const mobileBlock = STYLES_SOURCE.slice(mobileIdx, STYLES_SOURCE.indexOf("\n}", STYLES_SOURCE.indexOf(".gobp-threads-bar", mobileIdx)));
    expect(mobileBlock).toContain(".gobp-hollow-strip");
    expect(mobileBlock).toContain("flex-wrap: wrap");
    expect(mobileBlock).toContain("flex: 1 1 100%");
  });

  test("thread/pill badges use small radii and sessions flatten nested boxes", () => {
    const d0PillIdx = STYLES_SOURCE.indexOf(".gobp-d0-pill {");
    expect(STYLES_SOURCE.slice(d0PillIdx, STYLES_SOURCE.indexOf("}", d0PillIdx))).toContain("border-radius: var(--radius-sm);");
    const cardIdx = STYLES_SOURCE.indexOf(".gobp-d0-card {");
    const cardBlock = STYLES_SOURCE.slice(cardIdx, STYLES_SOURCE.indexOf("}", cardIdx));
    expect(cardBlock).toContain("background: transparent;");
    expect(cardBlock).not.toContain("border: 1px solid");
  });
});
