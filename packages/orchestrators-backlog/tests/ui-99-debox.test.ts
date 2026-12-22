import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connectErrorBanner, isOfflinePreviewError } from "../ui/offline-preview.ts";

const UI_DIR = join(import.meta.dir, "..", "ui");
const MAIN_SOURCE = readFileSync(join(UI_DIR, "main.ts"), "utf8");
const STYLES_SOURCE = readFileSync(join(UI_DIR, "styles.css"), "utf8");

describe("Issue #99 single orchestrators-backlog composer and calm offline preview", () => {
  test("classifies missing panel token and unreachable server as calm offline preview", () => {
    const tokenMissing = connectErrorBanner(new Error("Panel token missing. Open the panelUrl returned by the gobp tool result."));
    expect(tokenMissing.tone).toBe("info");
    expect(tokenMissing.text).toContain("Offline preview");
    expect(tokenMissing.text).not.toContain("Host connection failed");
    expect(tokenMissing.text).not.toContain("Panel token missing");

    const unreachable = connectErrorBanner(new Error("Cannot reach panel server: ECONNREFUSED"));
    expect(unreachable.tone).toBe("info");
    expect(isOfflinePreviewError("Panel server health check failed (503).")).toBe(true);

    const unexpected = connectErrorBanner(new Error("Something exploded"));
    expect(unexpected.tone).toBe("danger");
    expect(unexpected.text).toBe("Host connection failed: Something exploded");
    expect(isOfflinePreviewError("Something exploded")).toBe(false);
  });

  test("Depth-0 sessions section has no second composer and routes Reply into the bottom composer", () => {
    const start = MAIN_SOURCE.indexOf("function renderDepthZeroSessionsSection");
    const end = MAIN_SOURCE.indexOf("// Local view-side types matching compact server payloads");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const sectionSource = MAIN_SOURCE.slice(start, end);
    expect(sectionSource).not.toContain("gobp-thread-composer");
    expect(sectionSource).not.toContain('el("form"');
    expect(sectionSource).not.toContain("gobp-d0-pill");
    expect(sectionSource).toContain("bindReplyTargetToComposer(thread.id, session.id, session.id, session.title)");
    expect(MAIN_SOURCE).not.toContain("gobp-thread-composer");
    expect(MAIN_SOURCE).toContain("bindReplyTargetToComposer");
    expect(MAIN_SOURCE).toContain('makeBtn("Spawn D0"');
    expect(MAIN_SOURCE).toContain("connectErrorBanner(error)");
  });

  test("renders exactly one bottom composer mount and removes duplicate composer styles", () => {
    expect(MAIN_SOURCE.match(/composerSlot = el\("section", \{ class: "gobp-composer"/g)?.length ?? 0).toBe(1);
    expect(MAIN_SOURCE.match(/class: "gobp-composer-input"/g)?.length ?? 0).toBe(1);
    expect(STYLES_SOURCE).not.toContain(".gobp-thread-composer");
  });

  test("aligns parchment canvas/surface tokens, inspector serif and ghost button borders", () => {
    expect(STYLES_SOURCE).toContain("--bg-canvas: var(--color-background-primary, #F5F2EB);");
    expect(STYLES_SOURCE).toContain("--bg-surface: var(--color-background-secondary, #FAF8F4);");
    expect(STYLES_SOURCE).toContain("--bg-canvas: var(--color-background-primary, #161513);");
    expect(STYLES_SOURCE).toContain("--bg-surface: var(--color-background-secondary, #1E1C19);");
    expect(STYLES_SOURCE).toContain("--dur-paper: var(--hs-dur);");
    const titleIdx = STYLES_SOURCE.indexOf(".gobp-inspector-title {");
    expect(titleIdx).toBeGreaterThan(-1);
    const titleBlock = STYLES_SOURCE.slice(titleIdx, STYLES_SOURCE.indexOf("}", titleIdx));
    expect(titleBlock).toContain("font-family: var(--hs-serif);");
    const hollowBtnIdx = STYLES_SOURCE.indexOf(".gobp-hollow-btn {");
    const hollowBtnBlock = STYLES_SOURCE.slice(hollowBtnIdx, STYLES_SOURCE.indexOf("}", hollowBtnIdx));
    expect(hollowBtnBlock).toContain("border: 1px solid transparent;");
    expect(hollowBtnBlock).toContain("background: transparent;");
  });
});
