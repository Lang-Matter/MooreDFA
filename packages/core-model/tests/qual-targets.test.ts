import { describe, expect, test } from "bun:test";
import {
  DEFAULT_QUAL_ID,
  QUAL_CATALOG,
  WORKFLOW_QUAL_CATALOG,
  WORKFLOW_QUAL_IDS,
  buildMooreOptions,
  validateQualTargets,
} from "../src/index.ts";

describe("enriched frozen WORKFLOW_QUAL_CATALOG", () => {
  test("keeps the legacy fields and exact three qual ids", () => {
    expect(WORKFLOW_QUAL_CATALOG).toBe(QUAL_CATALOG);
    expect(WORKFLOW_QUAL_CATALOG.map((qual) => qual.id)).toEqual([
      "objective-quality",
      "time-to-delivery",
      "cost",
    ]);
    expect(WORKFLOW_QUAL_CATALOG.map((qual) => qual.label)).toEqual([
      "Objective quality",
      "Time to delivery",
      "Cost",
    ]);
    expect(WORKFLOW_QUAL_CATALOG.map((qual) => qual.direction)).toEqual(["higher", "lower", "lower"]);
    expect(WORKFLOW_QUAL_IDS).toEqual(["objective-quality", "time-to-delivery", "cost"]);
    expect(DEFAULT_QUAL_ID).toBe("objective-quality");
    expect(Object.isFrozen(WORKFLOW_QUAL_CATALOG)).toBe(true);
    for (const qual of WORKFLOW_QUAL_CATALOG) {
      expect(Object.isFrozen(qual)).toBe(true);
      expect(qual.description.length).toBeGreaterThan(0);
      expect(qual.shortLabel?.length ?? 0).toBeGreaterThan(0);
      expect(qual.metricUnit?.length ?? 0).toBeGreaterThan(0);
      expect(typeof qual.defaultBudgetCap).toBe("number");
      expect(Number.isFinite(qual.defaultBudgetCap)).toBe(true);
    }
  });

  test("options expose the same three quals", () => {
    const options = buildMooreOptions({});
    expect(options.quals.map((choice) => choice.value)).toEqual([
      "objective-quality",
      "time-to-delivery",
      "cost",
    ]);
  });
});

describe("validateQualTargets", () => {
  test("accepts valid targets and strips absent optional caps", () => {
    expect(validateQualTargets({ activeQualId: "cost", maxCostUsd: 2.5 })).toEqual({
      ok: true,
      errors: [],
      targets: { activeQualId: "cost", maxCostUsd: 2.5 },
    });
    expect(
      validateQualTargets({
        activeQualId: "time-to-delivery",
        maxDurationMs: 120000,
        minQualityScore: 90,
      }),
    ).toEqual({
      ok: true,
      errors: [],
      targets: {
        activeQualId: "time-to-delivery",
        maxDurationMs: 120000,
        minQualityScore: 90,
      },
    });
  });

  test("rejects unknown quals and malformed numeric caps", () => {
    expect(validateQualTargets(null).ok).toBe(false);
    expect(validateQualTargets({ activeQualId: "speed" }).ok).toBe(false);
    expect(validateQualTargets({}).ok).toBe(false);
    expect(validateQualTargets({ activeQualId: "cost", maxCostUsd: -1 }).ok).toBe(false);
    expect(validateQualTargets({ activeQualId: "cost", maxCostUsd: Number.NaN }).ok).toBe(false);
    expect(validateQualTargets({ activeQualId: "cost", maxCostUsd: Number.POSITIVE_INFINITY }).ok).toBe(false);
    expect(validateQualTargets({ activeQualId: "cost", maxCostUsd: "5" }).ok).toBe(false);
    expect(validateQualTargets({ activeQualId: "time-to-delivery", maxDurationMs: -5 }).ok).toBe(false);
    expect(validateQualTargets({ activeQualId: "objective-quality", minQualityScore: 101 }).ok).toBe(false);
    expect(validateQualTargets({ activeQualId: "objective-quality", minQualityScore: -1 }).ok).toBe(false);
  });
});
