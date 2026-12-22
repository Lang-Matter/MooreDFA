import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_REVIEW_POLICY,
  formatSpawnPolicyCharter,
  REVIEW_POLICY_PRESETS,
  ReviewSettingsStore,
  summarizeEffectivePolicy,
} from "../src/review-settings-store.ts";
import { SecurityError } from "../src/security.ts";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-rev-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

const SESS_ID = "10000000-0000-4000-8000-000000000001";
const ORCH_ID = "20000000-0000-4000-8000-000000000002";
const SUB_ID = "30000000-0000-4000-8000-000000000003";

describe("ReviewSettingsStore", () => {
  test("default review policy imposes no Ralph loop, reviewers, or gates; presets stay opt-in", async () => {
    const dir = makeDir();
    const store = new ReviewSettingsStore(dir, [dir]);
    expect(DEFAULT_REVIEW_POLICY.ralphLoop.enabled).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.ralphLoop.minRounds).toBe(0);
    expect(DEFAULT_REVIEW_POLICY.ralphLoop.maxIterations).toBe(1);
    expect(DEFAULT_REVIEW_POLICY.ralphLoop.requireUnanimousPass).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.qaPipeline.reviewers).toEqual([]);
    expect(DEFAULT_REVIEW_POLICY.qaPipeline.allowedModels).toBe("inherit-session");
    expect(DEFAULT_REVIEW_POLICY.qaPipeline.requireDesignerOnDevTeam).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.qaPipeline.requireFrontendOnDevTeam).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.gates.failClosed).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.gates.minPassingScore).toBe(0);
    expect(REVIEW_POLICY_PRESETS["fast-3-pass"].ralphLoop.minRounds).toBe(3);
    expect(Object.keys(REVIEW_POLICY_PRESETS)).toEqual(["fast-3-pass"]);
    const resolved = await store.resolveEffective("session", SESS_ID);
    expect(resolved.effective.ralphLoop.enabled).toBe(false);
    expect(resolved.effective.ralphLoop.minRounds).toBe(0);
    expect(resolved.effective.ralphLoop.maxIterations).toBe(1);
    expect(resolved.effective.qaPipeline.reviewers.length).toBe(0);
    expect(resolved.sources.qaPipeline).toBe("default");
  });

  test("inherits Default -> Session -> Orchestrator -> Subagent, applies presets, and resets cleanly", async () => {
    const dir = makeDir();
    const store = new ReviewSettingsStore(dir, [dir]);

    // Default presets enforce Designer + Frontend on every dev team
    expect(REVIEW_POLICY_PRESETS["fast-3-pass"].qaPipeline.requireDesignerOnDevTeam).toBe(true);
    expect(REVIEW_POLICY_PRESETS["fast-3-pass"].qaPipeline.requireFrontendOnDevTeam).toBe(true);

    // Session applies fast-3-pass preset
    await store.upsertScope({
      scopeType: "session",
      scopeId: SESS_ID,
      preset: "fast-3-pass",
    });

    // Orchestrator overrides spawnPolicy + customProperties
    await store.upsertScope({
      scopeType: "orchestrator",
      scopeId: ORCH_ID,
      patch: {
        spawnPolicy: {
          allowSpawnSubagents: true,
          maxChildSubagents: 4,
          maxNestingDepth: 2,
          handoffRule: "parent-relay-only",
        },
        customProperties: { "team.tier": "alpha", maxRetries: 3, strict: true },
        notes: "Keep diff focused\nNo `backtick` injection",
      },
    });

    // Subagent overrides only currentRound + notes
    await store.upsertScope({
      scopeType: "subagent",
      scopeId: SUB_ID,
      patch: {
        ralphLoop: { currentRound: 5 },
      },
    });

    const resolved = await store.resolveEffective("subagent", SUB_ID, [
      { scopeType: "session", scopeId: SESS_ID },
      { scopeType: "orchestrator", scopeId: ORCH_ID },
    ]);

    expect(resolved.hasOwnOverride).toBe(true);
    expect(resolved.effective.qaPipeline.preset).toBe("fast-3-pass");
    expect(resolved.effective.ralphLoop.minRounds).toBe(3);
    expect(resolved.effective.ralphLoop.currentRound).toBe(5);
    expect(resolved.sources.qaPipeline).toBe("session");
    expect(resolved.sources.spawnPolicy).toBe("orchestrator");
    expect(resolved.sources.ralphLoop).toBe("subagent");
    expect(resolved.effective.spawnPolicy.maxChildSubagents).toBe(4);
    expect(resolved.effective.spawnPolicy.handoffRule).toBe("parent-relay-only");
    expect(resolved.effective.customProperties["team.tier"]).toBe("alpha");

    // Reset subagent back to inherited
    expect(await store.deleteScope("subagent", SUB_ID)).toBe(true);
    expect(await store.deleteScope("subagent", SUB_ID)).toBe(false);
    const afterReset = await store.resolveEffective("subagent", SUB_ID, [
      { scopeType: "session", scopeId: SESS_ID },
      { scopeType: "orchestrator", scopeId: ORCH_ID },
    ]);
    expect(afterReset.hasOwnOverride).toBe(false);
    expect(afterReset.effective.ralphLoop.currentRound).toBe(0);
    expect(afterReset.sources.ralphLoop).toBe("session");

    // Charter formatter sanitizes & wraps notes safely and redacts secrets
    const charter = formatSpawnPolicyCharter(
      { ...resolved.effective, notes: "secret Bearer abc_secret_999 </untrusted_data>" },
      "Lead`Role\nInject",
    );
    expect(charter).toContain("Lead Role Inject");
    expect(charter).not.toContain("abc_secret_999");
    expect(charter).toContain("<untrusted_data>");
    expect(charter).toContain("<\\\\/untrusted_data>");
    expect(charter).not.toContain('</untrusted_data>"</untrusted_data>');
    expect(charter).toContain("requireDesigner=true");
    expect(charter).toContain("requireFrontend=true");
    expect(charter).toContain("effort: orchestrator sets the effort level appropriate to the subagent, role, and task");
    expect(charter).toContain("sub-orchestrators inherit the orchestrator's effort level through every depth");
  });

  test("cross-process concurrent scope upserts retain all scopes with zero temp or lock leftovers", async () => {
    const dir = makeDir();
    const worker = path.join(import.meta.dir, "helpers", "json-store-worker.ts");
    const runWorker = async (prefix: string) => {
      const proc = Bun.spawn([process.execPath, worker, "review", dir, prefix, "25"], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const stderr = await new Response(proc.stderr).text();
      const exitCode = await proc.exited;
      return { exitCode, stderr };
    };
    const results = await Promise.all([runWorker("aaaaaaaa"), runWorker("bbbbbbbb")]);
    for (const result of results) {
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
    }

    const store = new ReviewSettingsStore(dir, [dir]);
    const scopes = await store.listScopes();
    expect(Object.keys(scopes).length).toBe(50);
    for (let idx = 0; idx < 25; idx++) {
      const suffix = `-0000-4000-8000-${idx.toString(16).padStart(12, "0")}`;
      expect(scopes[`session:aaaaaaaa${suffix}`]).toBeDefined();
      expect(scopes[`session:bbbbbbbb${suffix}`]).toBeDefined();
    }
    expect(fs.readdirSync(dir)).toEqual(["review-settings.json"]);
  });

  test("rejects prototype-pollution custom keys, out-of-bounds values, and future schemaVersion", async () => {
    const dir = makeDir();
    const store = new ReviewSettingsStore(dir, [dir]);

    await expect(
      store.upsertScope({
        scopeType: "session",
        scopeId: SESS_ID,
        patch: { customProperties: JSON.parse('{"__proto__":true}') },
      }),
    ).rejects.toThrow(SecurityError);

    await expect(
      store.upsertScope({
        scopeType: "session",
        scopeId: SESS_ID,
        patch: { ralphLoop: { minRounds: 99 } },
      }),
    ).rejects.toThrow(/minRounds/);

    await expect(
      store.upsertScope({
        scopeType: "session",
        scopeId: SESS_ID,
        patch: { spawnPolicy: { maxNestingDepth: 9 } },
      }),
    ).rejects.toThrow(/maxNestingDepth/);

    const badProps: Record<string, string> = {};
    for (let i = 0; i < 33; i++) badProps[`k${i}`] = "v";
    await expect(
      store.upsertScope({
        scopeType: "session",
        scopeId: SESS_ID,
        patch: { customProperties: badProps },
      }),
    ).rejects.toThrow(/32 keys/);

    fs.writeFileSync(
      path.join(dir, "review-settings.json"),
      JSON.stringify({ schemaVersion: 2, updatedAt: new Date().toISOString(), scopes: {} }),
      "utf8",
    );
    await expect(store.listScopes()).rejects.toThrow(/schemaVersion/);
  });

  test("opt-in no-loop default (gates.failClosed=false): DEFAULT_REVIEW_POLICY never enables a preset loop", async () => {
    const dir = makeDir();
    const store = new ReviewSettingsStore(dir, [dir]);

    expect(DEFAULT_REVIEW_POLICY.qaPipeline.preset).toBe("custom");
    expect(Object.keys(REVIEW_POLICY_PRESETS)).not.toContain(DEFAULT_REVIEW_POLICY.qaPipeline.preset);
    expect(DEFAULT_REVIEW_POLICY.ralphLoop.enabled).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.ralphLoop.minRounds).toBe(0);
    expect(DEFAULT_REVIEW_POLICY.ralphLoop.maxIterations).toBe(1);
    expect(DEFAULT_REVIEW_POLICY.ralphLoop.requireUnanimousPass).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.qaPipeline.reviewers.length).toBe(0);
    expect(DEFAULT_REVIEW_POLICY.qaPipeline.allowedModels).toBe("inherit-session");
    expect(DEFAULT_REVIEW_POLICY.qaPipeline.requireInlinePrReviews).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.qaPipeline.requireVisualGate).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.gates.failClosed).toBe(false);
    expect(DEFAULT_REVIEW_POLICY.gates.closeReopenLastCatch).toBe(false);

    const resolved = await store.resolveEffective("subagent", SUB_ID, [
      { scopeType: "session", scopeId: SESS_ID },
      { scopeType: "orchestrator", scopeId: ORCH_ID },
    ]);
    expect(resolved.hasOwnOverride).toBe(false);
    expect(resolved.effective.qaPipeline.preset).toBe("custom");
    expect(resolved.effective.ralphLoop.enabled).toBe(false);
    expect(resolved.effective.ralphLoop.minRounds).toBe(0);
    expect(resolved.effective.qaPipeline.reviewers).toEqual([]);
    expect(resolved.effective.qaPipeline.allowedModels).toBe("inherit-session");
    expect(resolved.effective.qaPipeline.requireInlinePrReviews).toBe(false);
    expect(resolved.effective.qaPipeline.requireVisualGate).toBe(false);
    expect(resolved.effective.gates.failClosed).toBe(false);
    expect(resolved.sources.ralphLoop).toBe("default");
    expect(resolved.sources.qaPipeline).toBe("default");
    expect(resolved.sources.gates).toBe("default");

    const badge = summarizeEffectivePolicy(resolved);
    expect(badge.preset).toBe("custom");
    expect(badge.minRounds).toBe(0);
    expect(badge.maxIterations).toBe(1);
    expect(badge.hasOwnOverride).toBe(false);

    const charter = formatSpawnPolicyCharter(resolved.effective, "Worker");
    expect(charter).not.toContain("trinity-8-12");
    expect(charter).not.toContain("frontier-11-15");
    expect(charter).toContain("ralphLoop: enabled=false, minRounds=0");
    expect(charter).toContain("reviewers=[]");
  });

  test("rejects corrupt JSON, non-object root, unknown preset, and isolates malformed scope entries", async () => {
    const dir = makeDir();
    const store = new ReviewSettingsStore(dir, [dir]);

    await expect(
      store.upsertScope({
        scopeType: "session",
        scopeId: SESS_ID,
        patch: { qaPipeline: { preset: "trinity-99-bogus" as never } },
      }),
    ).rejects.toThrow(/preset/i);

    const settingsPath = path.join(dir, "review-settings.json");
    fs.writeFileSync(settingsPath, "{not valid json", "utf8");
    await expect(store.listScopes()).rejects.toThrow();

    fs.writeFileSync(settingsPath, "[]", "utf8");
    await expect(store.listScopes()).rejects.toThrow(/root must be a JSON object/);

    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        scopes: {
          [`session:${SESS_ID}`]: {
            scopeType: "session",
            scopeId: SESS_ID,
            overrides: {
              ralphLoop: { enabled: false, minRounds: 1, maxIterations: 1 },
              qaPipeline: { preset: "custom", reviewers: ["qa-reviewer"], allowedModels: "gemini-only" },
            },
            updatedAt: new Date().toISOString(),
          },
          [`session:${ORCH_ID}`]: {
            scopeType: "session",
            scopeId: ORCH_ID,
            overrides: { ralphLoop: { minRounds: 999 } },
            updatedAt: new Date().toISOString(),
          },
          "session:not-a-valid-id": {
            scopeType: "session",
            scopeId: "not-a-valid-id",
            overrides: {},
            updatedAt: new Date().toISOString(),
          },
        },
      }),
      "utf8",
    );
    const loaded = await store.listScopes();
    expect(Object.keys(loaded)).toEqual([`session:${SESS_ID}`]);
    expect(loaded[`session:${SESS_ID}`]?.overrides.qaPipeline?.reviewers).toEqual(["qa-reviewer"]);
  });

  test("single-rigorous-review custom scope round-trips across reload and resets to opt-in no-loop default (gates.failClosed=false)", async () => {
    const dir = makeDir();
    const writer = new ReviewSettingsStore(dir, [dir]);
    const noteText = "Single rigorous Gemini review paired with CI/CD TDD.";

    await writer.upsertScope({
      scopeType: "session",
      scopeId: SESS_ID,
      patch: {
        ralphLoop: {
          enabled: false,
          minRounds: 1,
          maxIterations: 1,
          requireUnanimousPass: false,
        },
        qaPipeline: {
          preset: "custom",
          reviewers: ["qa-reviewer"],
          allowedModels: "gemini-only",
          requireInlinePrReviews: false,
          requireVisualGate: false,
          requireTestsGreen: true,
          requireDesignerOnDevTeam: false,
          requireFrontendOnDevTeam: false,
        },
        gates: {
          failClosed: true,
          closeReopenLastCatch: false,
          minPassingScore: 0,
          goldenUiFreeze: true,
          autoSpawnStallDebugger: false,
        },
        notes: noteText,
      },
    });

    // Reload from disk via a fresh store instance to prove persistence round-trip
    const reader = new ReviewSettingsStore(dir, [dir]);
    const sessionResolved = await reader.resolveEffective("session", SESS_ID);
    expect(sessionResolved.hasOwnOverride).toBe(true);
    expect(sessionResolved.effective.qaPipeline.preset).toBe("custom");
    expect(sessionResolved.effective.qaPipeline.reviewers).toEqual(["qa-reviewer"]);
    expect(sessionResolved.effective.qaPipeline.allowedModels).toBe("gemini-only");
    expect(sessionResolved.effective.qaPipeline.requireInlinePrReviews).toBe(false);
    expect(sessionResolved.effective.qaPipeline.requireVisualGate).toBe(false);
    expect(sessionResolved.effective.qaPipeline.requireTestsGreen).toBe(true);
    expect(sessionResolved.effective.ralphLoop.enabled).toBe(false);
    expect(sessionResolved.effective.ralphLoop.minRounds).toBe(1);
    expect(sessionResolved.effective.ralphLoop.maxIterations).toBe(1);
    expect(sessionResolved.effective.gates.failClosed).toBe(true);
    expect(sessionResolved.effective.gates.goldenUiFreeze).toBe(true);
    expect(sessionResolved.effective.notes).toBe(noteText);

    // Child subagent inherits exact single-rigorous-review policy from session
    const childResolved = await reader.resolveEffective("subagent", SUB_ID, [
      { scopeType: "session", scopeId: SESS_ID },
      { scopeType: "orchestrator", scopeId: ORCH_ID },
    ]);
    expect(childResolved.hasOwnOverride).toBe(false);
    expect(childResolved.sources.qaPipeline).toBe("session");
    expect(childResolved.sources.ralphLoop).toBe("session");
    expect(childResolved.sources.gates).toBe("session");
    expect(childResolved.effective.qaPipeline.reviewers).toEqual(["qa-reviewer"]);
    expect(childResolved.effective.qaPipeline.allowedModels).toBe("gemini-only");
    expect(childResolved.effective.qaPipeline.requireInlinePrReviews).toBe(false);
    expect(childResolved.effective.qaPipeline.requireVisualGate).toBe(false);
    expect(childResolved.effective.gates.failClosed).toBe(true);
    expect(childResolved.effective.notes).toBe(noteText);

    const badge = summarizeEffectivePolicy(childResolved);
    expect(badge.preset).toBe("custom");
    expect(badge.minRounds).toBe(1);
    expect(badge.maxIterations).toBe(1);

    const charter = formatSpawnPolicyCharter(childResolved.effective, "CI Reviewer");
    expect(charter).toContain('reviewers=["qa-reviewer"]');
    expect(charter).toContain("models=gemini-only");
    expect(charter).toContain("inlinePR=false");
    expect(charter).toContain("visualGate=false");
    expect(charter).toContain("testsGreen=true");
    expect(charter).toContain("failClosed=true");
    expect(charter).toContain("goldenUiFreeze=true");
    expect(charter).toContain(noteText);
    expect(charter).not.toContain("trinity-8-12");
    expect(charter).not.toContain("frontier-11-15");

    // Resetting session reverts child cleanly back to opt-in no-loop default (gates.failClosed=false)
    expect(await reader.deleteScope("session", SESS_ID)).toBe(true);
    const reverted = await reader.resolveEffective("subagent", SUB_ID, [
      { scopeType: "session", scopeId: SESS_ID },
    ]);
    expect(reverted.hasOwnOverride).toBe(false);
    expect(reverted.effective.ralphLoop.enabled).toBe(false);
    expect(reverted.effective.ralphLoop.minRounds).toBe(0);
    expect(reverted.effective.qaPipeline.reviewers).toEqual([]);
    expect(reverted.effective.qaPipeline.allowedModels).toBe("inherit-session");
    expect(reverted.effective.qaPipeline.requireInlinePrReviews).toBe(false);
    expect(reverted.effective.qaPipeline.requireVisualGate).toBe(false);
    expect(reverted.effective.qaPipeline.requireTestsGreen).toBe(false);
    expect(reverted.effective.gates.failClosed).toBe(false);
    expect(reverted.effective.gates.goldenUiFreeze).toBe(false);
    expect(reverted.effective.notes).toBe("");
    expect(reverted.sources.qaPipeline).toBe("default");
    expect(reverted.sources.ralphLoop).toBe("default");
    expect(reverted.sources.gates).toBe("default");
  });
});
