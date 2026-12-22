import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ClaudeStepDebugger } from "./claude-step-debugger.ts";

export interface EffectFrameV1 {
  schema: "effect_frame_v1";
  frameId: string;
  sessionId: string;
  turnIndex: number;
  toolName: string;
  baseInput: Record<string, unknown>;
  createdAt: string;
}

export interface ClonedBranchCandidate {
  branchLabel: string;
  inputPatch: Record<string, unknown>;
}

export interface ScoredEffectBranch {
  branchLabel: string;
  effectiveInput: Record<string, unknown>;
  behavior: "allow" | "deny";
  pausedForStep: boolean;
  score: number;
  causalCutSeq: number;
  notes: string[];
}

export function cloneAndScoreEffectFrame(
  stepDebugger: ClaudeStepDebugger,
  frame: Omit<EffectFrameV1, "schema" | "frameId" | "createdAt">,
  candidates: ClonedBranchCandidate[],
) {
  const fullFrame: EffectFrameV1 = {
    schema: "effect_frame_v1",
    frameId: `eff-${crypto.randomBytes(4).toString("hex")}`,
    sessionId: frame.sessionId,
    turnIndex: frame.turnIndex,
    toolName: frame.toolName,
    baseInput: frame.baseInput,
    createdAt: new Date().toISOString(),
  };

  const branches: ScoredEffectBranch[] = candidates.map((cand, idx) => {
    const mergedInput = { ...fullFrame.baseInput, ...cand.inputPatch };
    const resp = stepDebugger.evaluateControlRequest(fullFrame.sessionId, fullFrame.turnIndex, {
      type: "control_request",
      request_id: `${fullFrame.frameId}-b${idx + 1}`,
      request: {
        subtype: "can_use_tool",
        tool_name: fullFrame.toolName,
        input: mergedInput,
      },
    });

    const notes: string[] = [];
    let score = 50;
    if (resp.response.response.behavior === "allow") {
      score += 30;
      notes.push("Allowed by active breakpoint policy");
    } else if (resp.debuggerMeta.pausedForStep) {
      score += 10;
      notes.push("Paused for human/agent step inspection");
    } else {
      score -= 25;
      notes.push("Denied by safety breakpoint");
    }
    if (mergedInput.dryRun === true || mergedInput.readOnly === true) {
      score += 15;
      notes.push("Non-destructive dryRun/readOnly guard enabled");
    }
    if (typeof mergedInput.timeoutMs === "number" && mergedInput.timeoutMs <= 15_000) {
      score += 5;
      notes.push("Bounded execution timeout");
    }

    return {
      branchLabel: cand.branchLabel,
      effectiveInput: resp.response.response.updatedInput ?? mergedInput,
      behavior: resp.response.response.behavior,
      pausedForStep: resp.debuggerMeta.pausedForStep,
      score: Math.max(0, Math.min(100, score)),
      causalCutSeq: resp.debuggerMeta.causalCutSeq,
      notes,
    };
  });

  const sorted = [...branches].sort((a, b) => b.score - a.score);
  return {
    ok: true,
    frame: fullFrame,
    winner: sorted[0] ?? null,
    branches: sorted,
  };
}

/**
 * Safely summarizes local `~/.claude/projects/` JSONL session files
 * (counts, sizes, mtimes ONLY — never reads or returns raw prompt contents).
 */
export function inspectClaudeSessionMetadata(claudeHome?: string) {
  const base = claudeHome ?? path.join(os.homedir(), ".claude", "projects");
  if (!fs.existsSync(base)) {
    return { ok: true, projectsDir: base.replace(/\\/g, "/"), exists: false, projectCount: 0, sessionFileCount: 0, recentFiles: [] };
  }

  let projectCount = 0;
  let sessionFileCount = 0;
  const recent: Array<{ projectSlug: string; fileName: string; sizeBytes: number; mtimeIso: string }> = [];

  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    projectCount++;
    const pDir = path.join(base, entry.name);
    let children: fs.Dirent[] = [];
    try {
      children = fs.readdirSync(pDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of children) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      sessionFileCount++;
      try {
        const st = fs.statSync(path.join(pDir, f.name));
        recent.push({
          projectSlug: entry.name.slice(0, 48),
          fileName: f.name,
          sizeBytes: st.size,
          mtimeIso: st.mtime.toISOString(),
        });
      } catch {}
    }
  }

  recent.sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso));
  return {
    ok: true,
    projectsDir: base.replace(/\\/g, "/"),
    exists: true,
    projectCount,
    sessionFileCount,
    recentFiles: recent.slice(0, 10),
  };
}
