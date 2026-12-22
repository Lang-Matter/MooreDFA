import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ALL_HARNESSES,
  ALL_SESSION_STATUSES,
  DARK_STUDY_PALETTE,
  DEFAULT_C4_LEVELS,
  HARNESS_ICON_MAP,
  HARNESS_LABELS,
  PARCHMENT_LIGHT_PALETTE,
  c4JumpTo,
  c4LayerDown,
  c4LayerUp,
  c4OwnerLabel,
  countNestedSubagents,
  createC4State,
  createDefaultWorkspaceState,
  createThread,
  dedupeProjects,
  getActiveThread,
  makeSessionOrchestrator,
  maxSubagentDepth,
  measureRenderBudgetMs,
  removeThread,
  setReplyTarget,
  submitComposer,
  switchThread,
  toggleSessionExpanded,
  toggleSubagentExpanded,
  updateThreadProjects,
  wcagContrastRatio,
  type HarnessId,
  type NestedSubagentNode,
  type SessionStatus,
  type StreamKind,
} from "../ui/threads-sessions-model.ts";

const ICONS_SOURCE = readFileSync(join(import.meta.dir, "..", "ui", "icons.ts"), "utf8");
const STYLES_SOURCE = readFileSync(join(import.meta.dir, "..", "ui", "styles.css"), "utf8");
const MAIN_SOURCE = readFileSync(join(import.meta.dir, "..", "ui", "main.ts"), "utf8");

function buildDeepChain(depth: number, harness: HarnessId, status: SessionStatus): NestedSubagentNode {
  const mk = (d: number): NestedSubagentNode => ({
    id: `sub-d${d}-${harness}-${status}`,
    role: `role-d${d}`,
    harness,
    depth: d,
    status,
    expanded: d === 1,
    entries: [{ id: `e-d${d}`, kind: (["thinking", "tool", "response"] as StreamKind[])[d % 3]!, text: `depth ${d} log` }],
    children: d < depth ? [mk(d + 1)] : [],
  });
  return mk(1);
}

// ---------------------------------------------------------------------------
// 1. Threads (linked_projects) CRUD, switching, deduplication (45 tests)
// ---------------------------------------------------------------------------
describe("Threads (linked_projects) combinatorial matrix", () => {
  const projectCombos: ReadonlyArray<readonly string[]> = [
    [],
    ["packages/core-model"],
    ["packages/core-model", "packages/debugger"],
    ["packages/core-model", "PACKAGES/CORE-MODEL", "  packages/core-model  "],
    ["a", "b", "c", "d", "e"],
    ["repo-1", "", "   ", "repo-2"],
    ["ui/main.ts", "ui/styles.css", "ui/icons.ts"],
    ["win\\path", "posix/path"],
    ["proj-alpha", "proj-beta", "proj-alpha"],
  ];

  for (let i = 0; i < projectCombos.length; i++) {
    const combo = projectCombos[i]!;
    test(`dedupeProjects #${i} normalizes and preserves first casing`, () => {
      const result = dedupeProjects(combo);
      const lower = result.map((p) => p.toLowerCase());
      expect(new Set(lower).size).toBe(lower.length);
      expect(result.every((p) => p.trim() === p && p.length > 0)).toBe(true);
    });

    test(`createThread #${i} activates new thread and links deduped projects`, () => {
      const base = createDefaultWorkspaceState();
      const next = createThread(base, `combo-${i}`, combo);
      const active = getActiveThread(next);
      expect(active.name).toBe(`combo-${i}`);
      expect(active.linkedProjects).toEqual(dedupeProjects(combo));
      expect(active.sessions).toEqual([]);
      expect(next.replyTarget).toBeNull();
    });

    test(`updateThreadProjects #${i} replaces linked projects cleanly`, () => {
      const base = createDefaultWorkspaceState();
      const targetId = base.threads[0]!.id;
      const next = updateThreadProjects(base, targetId, combo);
      expect(next.threads[0]!.linkedProjects).toEqual(dedupeProjects(combo));
    });

    test(`switchThread #${i} preserves thread isolation and clears foreign replyTarget`, () => {
      let state = createDefaultWorkspaceState();
      state = createThread(state, `iso-${i}`, combo);
      const newThreadId = state.activeThreadId;
      state = setReplyTarget(state, {
        threadId: newThreadId,
        sessionId: "ses-x",
        agentId: "sub-x",
        label: "sub-x",
      });
      const back = switchThread(state, "thread-moore-core");
      expect(back.activeThreadId).toBe("thread-moore-core");
      expect(back.replyTarget).toBeNull();
    });

    test(`removeThread #${i} keeps at least one thread and resets active safely`, () => {
      let state = createDefaultWorkspaceState();
      state = createThread(state, `rm-${i}`, combo);
      const rmId = state.activeThreadId;
      const after = removeThread(state, rmId);
      expect(after.threads.some((t) => t.id === rmId)).toBe(false);
      expect(after.threads.length).toBe(state.threads.length - 1);
      expect(after.threads.some((t) => t.id === after.activeThreadId)).toBe(true);
    });
  }
});

// ---------------------------------------------------------------------------
// 2. Vertical Depth-0 Sessions = ALWAYS Orchestrators (5 harnesses × 5 statuses × 3 checks = 75 tests)
// ---------------------------------------------------------------------------
describe("Depth-0 Sessions invariant: EVERY Session is always an Orchestrator", () => {
  for (const harness of ALL_HARNESSES) {
    for (const status of ALL_SESSION_STATUSES) {
      test(`session(${harness}, ${status}) enforces depth=0 and isOrchestrator=true`, () => {
        const s = makeSessionOrchestrator({
          id: `ses-${harness}-${status}`,
          title: `${harness} ${status}`,
          harness,
          status,
        });
        expect(s.depth).toBe(0);
        expect(s.isOrchestrator).toBe(true);
        expect(s.harness).toBe(harness);
        expect(s.status).toBe(status);
      });

      test(`submitComposer default routes to new Depth-0 Orchestrator for ${harness}/${status}`, () => {
        const base = createDefaultWorkspaceState();
        const prevCount = getActiveThread(base).sessions.length;
        const res = submitComposer(base, `Task for ${harness} in ${status}`, harness);
        expect(res.route).toBe("new-orchestrator-session");
        const active = getActiveThread(res.state);
        expect(active.sessions.length).toBe(prevCount + 1);
        expect(active.sessions[0]!.depth).toBe(0);
        expect(active.sessions[0]!.isOrchestrator).toBe(true);
        expect(active.sessions[0]!.harness).toBe(harness);
      });

      test(`toggleSessionExpanded flips expanded while keeping orchestrator invariant (${harness}/${status})`, () => {
        const base = createDefaultWorkspaceState();
        const tid = base.activeThreadId;
        const sid = getActiveThread(base).sessions[0]!.id;
        const before = getActiveThread(base).sessions[0]!.expanded;
        const toggled = toggleSessionExpanded(base, tid, sid);
        const after = getActiveThread(toggled).sessions[0]!;
        expect(after.expanded).toBe(!before);
        expect(after.depth).toBe(0);
        expect(after.isOrchestrator).toBe(true);
      });
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Slack-style nested subagent chains across depths 1–4 (60 tests)
// ---------------------------------------------------------------------------
describe("Slack-style nested chains depths 1-4", () => {
  for (const harness of ALL_HARNESSES) {
    for (const depth of [1, 2, 3, 4] as const) {
      test(`depth=${depth} harness=${harness} counts and maxDepth match`, () => {
        const rootSub = buildDeepChain(depth, harness, "running");
        expect(countNestedSubagents([rootSub])).toBe(depth);
        expect(maxSubagentDepth([rootSub])).toBe(depth);
      });

      test(`depth=${depth} harness=${harness} toggle deep leaf works immutably`, () => {
        const base = createDefaultWorkspaceState();
        const tid = base.activeThreadId;
        const rootSub = buildDeepChain(depth, harness, "idle");
        const ses = makeSessionOrchestrator({
          id: `ses-deep-${depth}-${harness}`,
          title: "Deep",
          harness,
          subagents: [rootSub],
        });
        const seeded = {
          ...base,
          threads: base.threads.map((t) => (t.id === tid ? { ...t, sessions: [ses] } : t)),
        };
        const leafId = `sub-d${depth}-${harness}-idle`;
        const next = toggleSubagentExpanded(seeded, tid, ses.id, leafId);
        let cur: NestedSubagentNode | undefined = getActiveThread(next).sessions[0]!.subagents[0];
        while (cur && cur.children.length > 0) cur = cur.children[0];
        expect(cur!.id).toBe(leafId);
        expect(cur!.expanded).toBe(depth === 1 ? false : true);
      });

      test(`depth=${depth} harness=${harness} targeted reply appends to exact nested node`, () => {
        const base = createDefaultWorkspaceState();
        const tid = base.activeThreadId;
        const rootSub = buildDeepChain(depth, harness, "waiting");
        const ses = makeSessionOrchestrator({
          id: `ses-r-${depth}-${harness}`,
          title: "Reply Deep",
          harness,
          subagents: [rootSub],
        });
        const leafId = `sub-d${depth}-${harness}-waiting`;
        const seeded = setReplyTarget(
          {
            ...base,
            threads: base.threads.map((t) => (t.id === tid ? { ...t, sessions: [ses] } : t)),
          },
          { threadId: tid, sessionId: ses.id, agentId: leafId, label: `role-d${depth}` },
        );
        const res = submitComposer(seeded, `ping depth ${depth}`);
        expect(res.route).toBe("targeted-reply");
        expect(res.targetAgentId).toBe(leafId);
        expect(res.state.replyTarget).toBeNull();
        expect(getActiveThread(res.state).sessions.length).toBe(1);
        let cur: NestedSubagentNode | undefined = getActiveThread(res.state).sessions[0]!.subagents[0];
        while (cur && cur.children.length > 0) cur = cur.children[0];
        expect(cur!.entries.some((e) => e.text === `ping depth ${depth}`)).toBe(true);
      });
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Composer routing across prompts × reply targets × whitespace (25 tests)
// ---------------------------------------------------------------------------
describe("Composer routing: default new Depth-0 Session vs targeted Reply", () => {
  const inputs = ["", "   ", "Ship patch", "Audit contrast", "Check C4 drill-down"];
  for (const input of inputs) {
    for (const mode of ["default", "reply-session", "reply-subagent", "cancel-reply", "foreign-thread"] as const) {
      test(`mode=${mode} input=${JSON.stringify(input)}`, () => {
        let state = createDefaultWorkspaceState();
        const active = getActiveThread(state);
        const ses = active.sessions[0]!;
        const sub = ses.subagents[0]!;
        if (mode === "reply-session") {
          state = setReplyTarget(state, { threadId: active.id, sessionId: ses.id, agentId: ses.id, label: ses.title });
        } else if (mode === "reply-subagent") {
          state = setReplyTarget(state, { threadId: active.id, sessionId: ses.id, agentId: sub.id, label: sub.role });
        } else if (mode === "cancel-reply") {
          state = setReplyTarget(state, { threadId: active.id, sessionId: ses.id, agentId: sub.id, label: sub.role });
          state = setReplyTarget(state, null);
        } else if (mode === "foreign-thread") {
          state = setReplyTarget(state, { threadId: "other-thread", sessionId: ses.id, agentId: sub.id, label: sub.role });
        }

        const res = submitComposer(state, input);
        if (input.trim() === "") {
          expect(res.route).toBe("noop");
        } else if (mode === "reply-session" || mode === "reply-subagent") {
          expect(res.route).toBe("targeted-reply");
          expect(res.state.replyTarget).toBeNull();
        } else {
          expect(res.route).toBe("new-orchestrator-session");
          expect(res.createdSessionId).toBeTruthy();
        }
      });
    }
  }
});

// ---------------------------------------------------------------------------
// 5. Interactive C4 click-down / zoom-up / jumpTo / ownerLabel (42 tests)
// ---------------------------------------------------------------------------
describe("Interactive C4 navigation stack across all 7 levels", () => {
  for (let depth = 0; depth < DEFAULT_C4_LEVELS.length; depth++) {
    const level = DEFAULT_C4_LEVELS[depth]!;
    test(`drill down through level ${depth} (${level}) preserves order`, () => {
      let nav = createC4State();
      for (let k = 1; k <= depth; k++) {
        nav = c4LayerDown(nav, { id: `n-${k}`, level: DEFAULT_C4_LEVELS[k]!, label: `L${k}` });
      }
      expect(nav.stack.length).toBe(depth + 1);
      expect(nav.stack[nav.stack.length - 1]!.level).toBe(level);
    });

    test(`layerUp from level ${depth} (${level}) clamps safely at Context`, () => {
      let nav = createC4State();
      for (let k = 1; k <= depth; k++) {
        nav = c4LayerDown(nav, { id: `n-${k}`, level: DEFAULT_C4_LEVELS[k]!, label: `L${k}` });
      }
      const up = c4LayerUp(nav);
      expect(up.stack.length).toBe(Math.max(1, depth));
    });

    test(`jumpTo(0) from level ${depth} (${level}) returns to Context`, () => {
      let nav = createC4State();
      for (let k = 1; k <= depth; k++) {
        nav = c4LayerDown(nav, { id: `n-${k}`, level: DEFAULT_C4_LEVELS[k]!, label: `L${k}` });
      }
      const home = c4JumpTo(nav, 0);
      expect(home.stack.length).toBe(1);
      expect(home.stack[0]!.level).toBe("context");
    });

    test(`ownerLabel at level ${depth} (${level}) reports parent frame owner`, () => {
      let nav = createC4State();
      for (let k = 1; k <= depth; k++) {
        nav = c4LayerDown(nav, { id: `n-${k}`, level: DEFAULT_C4_LEVELS[k]!, label: `Owner-${k}` });
      }
      expect(c4OwnerLabel(nav)).toBe(depth >= 1 ? (depth === 1 ? "Context" : `Owner-${depth - 1}`) : "Context");
    });

    test(`rejects invalid upward/same-level drill at level ${depth} (${level})`, () => {
      let nav = createC4State();
      for (let k = 1; k <= depth; k++) {
        nav = c4LayerDown(nav, { id: `n-${k}`, level: DEFAULT_C4_LEVELS[k]!, label: `L${k}` });
      }
      const same = c4LayerDown(nav, { id: "dup", level, label: "Dup" });
      expect(same.stack.length).toBe(nav.stack.length);
    });

    test(`jumpTo out-of-bounds from level ${depth} is safe no-op`, () => {
      let nav = createC4State();
      for (let k = 1; k <= depth; k++) {
        nav = c4LayerDown(nav, { id: `n-${k}`, level: DEFAULT_C4_LEVELS[k]!, label: `L${k}` });
      }
      expect(c4JumpTo(nav, -1)).toEqual(nav);
      expect(c4JumpTo(nav, 99)).toEqual(nav);
    });
  }
});

// ---------------------------------------------------------------------------
// 6. Autism puzzle piece & subtle harness-native SVG icons (zero G/A/C/O/M letters) (24 tests)
// ---------------------------------------------------------------------------
describe("Icons: Autism puzzle piece & subtle paper-pencil harness-native SVGs", () => {
  test("plugins icon defines puzzle piece SVG path in ui/icons.ts", () => {
    expect(ICONS_SOURCE).toContain("plugins:");
    expect(ICONS_SOURCE).toContain("1.55 1.55");
  });

  test("navigation & panel icons exist in ui/icons.ts", () => {
    for (const name of ["home", "panelOne", "panelTwo", "layerUp", "layerDown"]) {
      expect(ICONS_SOURCE).toContain(`${name}:`);
    }
  });

  test("uses crisp 1.35px stroke width", () => {
    expect(ICONS_SOURCE).toContain('stroke-width", "1.35"');
  });

  for (const harness of ALL_HARNESSES) {
    const iconName = HARNESS_ICON_MAP[harness];
    test(`harness ${harness} maps to SVG icon ${iconName}`, () => {
      expect(ICONS_SOURCE).toContain(`${iconName}:`);
      expect(HARNESS_LABELS[harness].length).toBeGreaterThan(2);
    });

    test(`harness icon ${iconName} has zero text/letter nodes`, () => {
      const idx = ICONS_SOURCE.indexOf(`${iconName}:`);
      expect(idx).toBeGreaterThan(-1);
      const block = ICONS_SOURCE.slice(idx, ICONS_SOURCE.indexOf("],", idx) + 2);
      expect(block).not.toContain("<text");
      expect(block).not.toContain('"text"');
    });

    test(`harness ${harness} icon never renders single-letter badge fallback`, () => {
      const badLetter = new RegExp(`["']${harness[0]!.toUpperCase()}["']`);
      const idx = ICONS_SOURCE.indexOf(`${iconName}:`);
      const block = ICONS_SOURCE.slice(idx, ICONS_SOURCE.indexOf("],", idx) + 2);
      expect(badLetter.test(block)).toBe(false);
    });

    test(`main.ts imports HARNESS_ICON_MAP for native harness icons (${harness})`, () => {
      expect(MAIN_SOURCE).toContain("HARNESS_ICON_MAP");
    });
  }

  test("zero forbidden sinks (innerHTML / eval / EventSource) in ui/styles.css & ui/icons.ts", () => {
    for (const src of [ICONS_SOURCE, STYLES_SOURCE]) {
      expect(src).not.toMatch(/\binnerHTML\b/);
      expect(src).not.toMatch(/\bouterHTML\b/);
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toMatch(/\bEventSource\b/);
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Light Parchment & Dark Study WCAG AA contrast (>= 4.5:1) (30 tests)
// ---------------------------------------------------------------------------
describe("WCAG 2.2 AA contrast ratios across Parchment Light & Dark Study", () => {
  const lightPairs: ReadonlyArray<readonly [string, string, string]> = [
    ["primary on canvas", PARCHMENT_LIGHT_PALETTE.textPrimary, PARCHMENT_LIGHT_PALETTE.bgCanvas],
    ["primary on surface", PARCHMENT_LIGHT_PALETTE.textPrimary, PARCHMENT_LIGHT_PALETTE.bgSurface],
    ["primary on elevated", PARCHMENT_LIGHT_PALETTE.textPrimary, PARCHMENT_LIGHT_PALETTE.bgElevated],
    ["primary on subtle", PARCHMENT_LIGHT_PALETTE.textPrimary, PARCHMENT_LIGHT_PALETTE.bgSubtle],
    ["primary on accentSoft", PARCHMENT_LIGHT_PALETTE.textPrimary, PARCHMENT_LIGHT_PALETTE.accentSoft],
    ["primary on successBg", PARCHMENT_LIGHT_PALETTE.textPrimary, PARCHMENT_LIGHT_PALETTE.successBg],
    ["secondary on canvas", PARCHMENT_LIGHT_PALETTE.textSecondary, PARCHMENT_LIGHT_PALETTE.bgCanvas],
    ["secondary on surface", PARCHMENT_LIGHT_PALETTE.textSecondary, PARCHMENT_LIGHT_PALETTE.bgSurface],
    ["secondary on elevated", PARCHMENT_LIGHT_PALETTE.textSecondary, PARCHMENT_LIGHT_PALETTE.bgElevated],
    ["muted on canvas", PARCHMENT_LIGHT_PALETTE.textMuted, PARCHMENT_LIGHT_PALETTE.bgCanvas],
    ["muted on surface", PARCHMENT_LIGHT_PALETTE.textMuted, PARCHMENT_LIGHT_PALETTE.bgSurface],
    ["muted on elevated", PARCHMENT_LIGHT_PALETTE.textMuted, PARCHMENT_LIGHT_PALETTE.bgElevated],
    ["accent on surface", PARCHMENT_LIGHT_PALETTE.accent, PARCHMENT_LIGHT_PALETTE.bgSurface],
    ["accentHover on accentSoft", PARCHMENT_LIGHT_PALETTE.accentHover, PARCHMENT_LIGHT_PALETTE.accentSoft],
    ["success on successBg", PARCHMENT_LIGHT_PALETTE.success, PARCHMENT_LIGHT_PALETTE.successBg],
    ["borderControl on surface", PARCHMENT_LIGHT_PALETTE.borderControl, PARCHMENT_LIGHT_PALETTE.bgSurface],
  ];

  const darkPairs: ReadonlyArray<readonly [string, string, string]> = [
    ["primary on canvas", DARK_STUDY_PALETTE.textPrimary, DARK_STUDY_PALETTE.bgCanvas],
    ["primary on surface", DARK_STUDY_PALETTE.textPrimary, DARK_STUDY_PALETTE.bgSurface],
    ["primary on elevated", DARK_STUDY_PALETTE.textPrimary, DARK_STUDY_PALETTE.bgElevated],
    ["primary on subtle", DARK_STUDY_PALETTE.textPrimary, DARK_STUDY_PALETTE.bgSubtle],
    ["primary on accentSoft", DARK_STUDY_PALETTE.textPrimary, DARK_STUDY_PALETTE.accentSoft],
    ["primary on successBg", DARK_STUDY_PALETTE.textPrimary, DARK_STUDY_PALETTE.successBg],
    ["secondary on canvas", DARK_STUDY_PALETTE.textSecondary, DARK_STUDY_PALETTE.bgCanvas],
    ["secondary on surface", DARK_STUDY_PALETTE.textSecondary, DARK_STUDY_PALETTE.bgSurface],
    ["secondary on elevated", DARK_STUDY_PALETTE.textSecondary, DARK_STUDY_PALETTE.bgElevated],
    ["muted on canvas", DARK_STUDY_PALETTE.textMuted, DARK_STUDY_PALETTE.bgCanvas],
    ["muted on surface", DARK_STUDY_PALETTE.textMuted, DARK_STUDY_PALETTE.bgSurface],
    ["muted on elevated", DARK_STUDY_PALETTE.textMuted, DARK_STUDY_PALETTE.bgElevated],
    ["accent on surface", DARK_STUDY_PALETTE.accent, DARK_STUDY_PALETTE.bgSurface],
    ["accent on canvas", DARK_STUDY_PALETTE.accent, DARK_STUDY_PALETTE.bgCanvas],
    ["success on successBg", DARK_STUDY_PALETTE.success, DARK_STUDY_PALETTE.successBg],
    ["borderControl on surface", DARK_STUDY_PALETTE.borderControl, DARK_STUDY_PALETTE.bgSurface],
  ];

  for (const [label, fg, bg] of lightPairs) {
    test(`light parchment ${label} (${fg} / ${bg}) >= 4.5:1`, () => {
      expect(wcagContrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    });
  }

  for (const [label, fg, bg] of darkPairs) {
    test(`dark study ${label} (${fg} / ${bg}) >= 4.5:1`, () => {
      expect(wcagContrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

// ---------------------------------------------------------------------------
// 8. <16ms batch state + render computation benchmarks (25 tests)
// ---------------------------------------------------------------------------
describe("Render & state computation budget (<16ms avg)", () => {
  for (const batchSize of [10, 25, 50, 100, 200]) {
    test(`create + switch threads (${batchSize} threads) stays <16ms`, () => {
      const m = measureRenderBudgetMs(10, () => {
        let s = createDefaultWorkspaceState();
        for (let i = 0; i < batchSize; i++) s = createThread(s, `t-${i}`, [`p-${i}`]);
        s = switchThread(s, s.threads[0]!.id);
        expect(s.threads.length).toBeGreaterThan(batchSize);
      });
      expect(m.withinBudget).toBe(true);
    });

    test(`spawn Depth-0 Orchestrator Sessions (${batchSize}) stays <16ms`, () => {
      const m = measureRenderBudgetMs(5, () => {
        let s = createDefaultWorkspaceState();
        for (let i = 0; i < batchSize; i++) {
          s = submitComposer(s, `spawn ${i}`, ALL_HARNESSES[i % ALL_HARNESSES.length]!).state;
        }
        expect(getActiveThread(s).sessions.length).toBeGreaterThanOrEqual(batchSize);
      });
      expect(m.withinBudget).toBe(true);
    });

    test(`C4 drill-down + zoom-up (${batchSize} cycles) stays <16ms`, () => {
      const m = measureRenderBudgetMs(10, () => {
        let nav = createC4State();
        for (let i = 0; i < batchSize; i++) {
          nav = c4LayerDown(nav, { id: `h-${i}`, level: "harness", label: `H${i}` });
          nav = c4LayerDown(nav, { id: `t-${i}`, level: "thread", label: `T${i}` });
          nav = c4LayerUp(nav);
          nav = c4LayerUp(nav);
        }
        expect(nav.stack.length).toBe(1);
      });
      expect(m.withinBudget).toBe(true);
    });

    test(`countNestedSubagents across 4-level chain (${batchSize}x) stays <16ms`, () => {
      const chain = buildDeepChain(4, "google", "running");
      const m = measureRenderBudgetMs(10, () => {
        let total = 0;
        for (let i = 0; i < batchSize; i++) total += countNestedSubagents([chain]);
        expect(total).toBe(batchSize * 4);
      });
      expect(m.withinBudget).toBe(true);
    });

    test(`WCAG contrast computation (${batchSize} pairs) stays <16ms`, () => {
      const m = measureRenderBudgetMs(10, () => {
        for (let i = 0; i < batchSize; i++) {
          expect(wcagContrastRatio(PARCHMENT_LIGHT_PALETTE.textPrimary, PARCHMENT_LIGHT_PALETTE.bgCanvas)).toBeGreaterThan(10);
        }
      });
      expect(m.withinBudget).toBe(true);
    });
  }
});
