import { describe, expect, test } from "bun:test";
import { isValidScopeId, resolvePanelRoute, tabForView } from "../ui/panel-view-routing.ts";

const SCOPE = "11111111-2222-4333-8444-555555555555";

describe("entrypoint view routing", () => {
  test("structuredContent.view wins over defaultTab", () => {
    expect(resolvePanelRoute({ view: "stalled", defaultTab: "backlog" })).toEqual({ view: "stalled" });
  });

  test("falls back to defaultTab mapping (orchestrators -> agents)", () => {
    expect(resolvePanelRoute({ defaultTab: "orchestrators" })).toEqual({ view: "agents" });
    expect(resolvePanelRoute({ defaultTab: "backlog" })).toEqual({ view: "backlog" });
    expect(resolvePanelRoute({ defaultTab: "review-policy" })).toEqual({ view: "review-policy" });
    expect(resolvePanelRoute({ defaultTab: "stalled" })).toEqual({ view: "stalled" });
  });

  test("unknown view falls back to defaultTab; unknown both -> null", () => {
    expect(resolvePanelRoute({ view: "bogus", defaultTab: "agents" })).toEqual({ view: "agents" });
    expect(resolvePanelRoute({ view: "bogus" })).toBeNull();
    expect(resolvePanelRoute({})).toBeNull();
    expect(resolvePanelRoute(undefined)).toBeNull();
  });

  test("review-policy carries a validated, lower-cased focusScopeId", () => {
    expect(resolvePanelRoute({ view: "review-policy", focusScopeId: SCOPE.toUpperCase() })).toEqual({
      view: "review-policy",
      focusScopeId: SCOPE,
    });
  });

  test("invalid or injected focusScopeId is dropped", () => {
    expect(resolvePanelRoute({ view: "review-policy", focusScopeId: "../etc" })).toEqual({ view: "review-policy" });
    expect(resolvePanelRoute({ view: "review-policy", focusScopeId: `${SCOPE}\" onload=x` })).toEqual({
      view: "review-policy",
    });
    expect(resolvePanelRoute({ view: "agents", focusScopeId: SCOPE })).toEqual({ view: "agents" });
  });

  test("policy and stalled views live on the agents tab", () => {
    expect(tabForView("agents")).toBe("orchestrators");
    expect(tabForView("review-policy")).toBe("orchestrators");
    expect(tabForView("stalled")).toBe("orchestrators");
    expect(tabForView("backlog")).toBe("backlog");
  });

  test("scope id validator", () => {
    expect(isValidScopeId(SCOPE)).toBe(true);
    expect(isValidScopeId("not-a-uuid")).toBe(false);
    expect(isValidScopeId(42)).toBe(false);
  });
});
