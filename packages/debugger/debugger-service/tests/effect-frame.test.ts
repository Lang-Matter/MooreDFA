import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import { cloneAndScoreEffectFrame, inspectClaudeSessionMetadata } from "../src/effect-frame.ts";

describe("Epoch 7: Serializable effect_frame_v1 Cloner & Safe Claude Session Inspector", () => {
  test("clones a paused tool call into competing branches and selects highest-scoring safe Pareto winner", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "effect-frame-"));
    const dbg = new ClaudeStepDebugger(path.join(tmpDir, "eff.sqlite"));

    const res = cloneAndScoreEffectFrame(
      dbg,
      {
        sessionId: "sess-eff-1",
        turnIndex: 4,
        toolName: "Edit",
        baseInput: { path: "server.ts" },
      },
      [
        { branchLabel: "raw-write", inputPatch: { force: true } },
        { branchLabel: "guarded-dry-run", inputPatch: { dryRun: true, timeoutMs: 5000 } },
      ],
    );

    expect(res.ok).toBe(true);
    expect(res.frame.schema).toBe("effect_frame_v1");
    expect(res.branches.length).toBe(2);
    expect(res.winner?.branchLabel).toBe("guarded-dry-run");
    expect(res.winner?.score).toBe(100);
    expect(res.winner?.causalCutSeq).toBeGreaterThanOrEqual(1);

    const meta = inspectClaudeSessionMetadata();
    expect(meta.ok).toBe(true);
    expect(typeof meta.sessionFileCount).toBe("number");

    dbg.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });
});
