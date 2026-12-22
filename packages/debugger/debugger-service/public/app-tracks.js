(function () {
  "use strict";

  const trackState = {
    branches: [],
    replayResult: null,
    branchDiffResult: null,
    stepQueue: [],
    combos: [],
    comboRuns: new Map(),
    harnesses: null,
    hookAudit: null,
    xrayResult: null,
    diffResult: null,
    handoffs: [],
  };

  function updatePausedBadge(count) {
    const badge = document.getElementById("paused-count-badge");
    if (!badge) return;
    const n = Number.isFinite(count) ? count : trackState.stepQueue.filter((b) => b.status === "paused").length;
    badge.textContent = String(n);
    badge.className = "tab-count-badge" + (n > 0 ? " is-paused" : "");
    badge.setAttribute("aria-label", `${n} paused step breakpoints`);
  }

  async function loadBranches(ctx) {
    const data = await ctx.apiFetch("tm-branches", "/api/automaton/branches").catch(() => null);
    if (data && Array.isArray(data.snapshots)) {
      trackState.branches = data.snapshots;
      if (ctx.getActiveTab() === "spec") ctx.renderSpecTab();
    }
    return trackState.branches;
  }

  async function loadStepQueue(ctx) {
    const data = await ctx.apiFetch("step-queue", "/api/step/queue").catch(() => null);
    if (data && Array.isArray(data.breaks)) {
      trackState.stepQueue = data.breaks;
      updatePausedBadge();
      if (ctx.getActiveTab() === "debug") ctx.renderDebugTab();
    }
    return trackState.stepQueue;
  }

  async function loadCombos(ctx) {
    const data = await ctx.apiFetch("omc-combos", "/api/omc/combos").catch(() => null);
    if (data && Array.isArray(data.combos)) {
      trackState.combos = data.combos;
      if (ctx.getActiveTab() === "omc") ctx.renderOmcTab();
    }
    return trackState.combos;
  }

  async function loadXrayData(ctx, refreshProbe) {
    const [hp, ha, ho] = await Promise.all([
      ctx.apiFetch("h-probe", "/api/harnesses/probe" + (refreshProbe ? "?refresh=1" : "")).catch(() => null),
      ctx.apiFetch("h-audit", "/api/hooks/audit").catch(() => null),
      ctx.apiFetch("handoffs", "/api/handoffs?limit=15").catch(() => null),
    ]);
    if (hp) trackState.harnesses = hp;
    if (ha) trackState.hookAudit = ha;
    if (ho) trackState.handoffs = ho.handoffs || [];
    if (ctx.getActiveTab() === "xray") renderXrayTab(ctx);
  }

  // ---- Track 2: Time-Machine (Freeze / Fork / Replay / Diff) ----
  function renderTimeMachineCard(ctx) {
    const { el, card, postJson, toast } = ctx;
    const aut = ctx.getAutomaton();
    const snaps = trackState.branches;

    const branchIn = el("input", {
      className: "input", type: "text", placeholder: "Branch (e.g. main)",
      value: "main", "data-testid": "tm-branch-name",
    });
    const noteIn = el("input", {
      className: "input", type: "text", placeholder: "Snapshot note",
      value: aut ? `Frozen @ ${aut.currentState}` : "Checkpoint", "data-testid": "tm-snapshot-note",
    });

    const body = [
      el("div", { className: "form-grid" }, [branchIn, noteIn]),
      el("div", { className: "row-inline" }, [
        el("button", {
          type: "button", className: "btn btn-primary btn-sm", "data-testid": "btn-tm-snapshot", text: "Freeze Snapshot",
          onClick: async () => {
            if (!aut) return;
            const r = await postJson("tm-snap", "/api/automaton/snapshot", {
              automatonId: aut.automatonId, branchName: branchIn.value.trim() || "main", note: noteIn.value.trim() || undefined,
            });
            if (r && r.snapshot) {
              toast(`Frozen snapshot ${r.snapshot.snapshotId} (${r.snapshot.branchName})`);
              if (r.automaton) ctx.applyAutomaton(r.automaton, ctx.getFrames());
              await loadBranches(ctx);
            }
          },
        }),
        el("button", {
          type: "button", className: "btn btn-sm", "data-testid": "btn-tm-fork-latest", disabled: snaps.length === 0, text: "Fork Latest",
          onClick: async () => {
            const latest = snaps[0];
            if (!latest) return;
            const r = await postJson("tm-fork", "/api/automaton/fork", {
              snapshotId: latest.snapshotId, branchName: `fork-${Date.now().toString(36).slice(-4)}`,
            });
            if (r && r.forkedAutomaton) {
              toast(`Forked branch ${r.branchSnapshot ? r.branchSnapshot.branchName : "new"}`);
              await Promise.all([ctx.loadAutomatonList(), loadBranches(ctx)]);
            }
          },
        }),
        el("button", {
          type: "button", className: "btn btn-sm", "data-testid": "btn-tm-replay-latest", disabled: snaps.length === 0, text: "Replay Latest",
          onClick: async () => {
            const latest = snaps[0];
            if (!latest) return;
            const r = await postJson("tm-replay", "/api/automaton/replay", { snapshotId: latest.snapshotId });
            if (r) {
              trackState.replayResult = r;
              toast(r.stateHashMatch ? `Replay SHA-256 MATCH (${r.replayedSteps} steps)` : "Replay hash mismatch", !r.stateHashMatch);
              ctx.renderSpecTab();
            }
          },
        }),
      ]),
    ];

    if (trackState.replayResult) {
      const rp = trackState.replayResult;
      body.push(el("div", { className: "result-banner " + (rp.stateHashMatch ? "is-ok" : "is-err"), "data-testid": "tm-replay-result" }, [
        el("span", { text: `SHA-256 ${rp.stateHashMatch ? "MATCH ✓" : "MISMATCH ✕"}` }),
        el("span", { text: `· ${rp.replayedSteps} steps` }),
        el("span", { text: `· ${rp.finalState} === ${rp.expectedState}` }),
        el("span", { text: `· ${rp.durationMs}ms` }),
      ]));
    }

    if (snaps.length >= 2) {
      const selA = el("select", { className: "select", "aria-label": "Snapshot A", "data-testid": "tm-diff-a" },
        snaps.map((s) => el("option", { value: s.snapshotId, text: `${s.branchName} · ${s.stateAtFreeze} (#${s.stepIndexAtFreeze})` })),
      );
      const selB = el("select", { className: "select", "aria-label": "Snapshot B", "data-testid": "tm-diff-b" },
        snaps.map((s) => el("option", { value: s.snapshotId, text: `${s.branchName} · ${s.stateAtFreeze} (#${s.stepIndexAtFreeze})` })),
      );
      selB.selectedIndex = 1;
      body.push(el("div", { className: "form-grid" }, [selA, selB]));
      body.push(el("div", { className: "row-inline" }, [
        el("button", {
          type: "button", className: "btn btn-sm", "data-testid": "btn-tm-diff", text: "Diff Branches",
          onClick: async () => {
            const r = await postJson("tm-diff", "/api/automaton/diff-branches", { snapshotA: selA.value, snapshotB: selB.value });
            if (r && r.diff) {
              trackState.branchDiffResult = r.diff;
              toast(`Diff: ${r.diff.branchA} vs ${r.diff.branchB}`);
              ctx.renderSpecTab();
            }
          },
        }),
      ]));
    }

    if (trackState.branchDiffResult) {
      const d = trackState.branchDiffResult;
      body.push(el("div", { className: "result-banner " + (d.identicalHistory ? "is-ok" : ""), "data-testid": "tm-diff-result" }, [
        el("span", { text: `${d.branchA} (${d.stateA}) vs ${d.branchB} (${d.stateB})` }),
        el("span", { text: `· Δsteps ${d.stepDelta}` }),
        el("span", { text: d.divergedAtStep !== null ? `· diverged @ step ${d.divergedAtStep}` : "· identical history" }),
      ]));
    }

    const snapList = snaps.length
      ? snaps.slice(0, 8).map((s) => el("div", { className: "list-item", "data-testid": "tm-snap-" + s.snapshotId }, [
          el("div", { className: "row-inline" }, [
            el("span", { className: "badge badge-accent", text: s.branchName }),
            el("span", { className: "mono-text", text: `${s.stateAtFreeze} · step ${s.stepIndexAtFreeze} · ${s.stateHash.slice(0, 8)}` }),
          ]),
          el("div", { className: "row-inline" }, [
            el("button", {
              type: "button", className: "btn btn-sm", text: "Replay",
              onClick: async () => {
                const r = await postJson("tm-replay", "/api/automaton/replay", { snapshotId: s.snapshotId });
                if (r) {
                  trackState.replayResult = r;
                  toast(r.stateHashMatch ? `Replay SHA-256 MATCH (${r.replayedSteps} steps)` : "Replay mismatch", !r.stateHashMatch);
                  ctx.renderSpecTab();
                }
              },
            }),
            el("button", {
              type: "button", className: "btn btn-sm", text: "Fork",
              onClick: async () => {
                const r = await postJson("tm-fork", "/api/automaton/fork", { snapshotId: s.snapshotId, branchName: `${s.branchName}-fork` });
                if (r && r.forkedAutomaton) {
                  toast(`Forked from ${s.snapshotId}`);
                  await Promise.all([ctx.loadAutomatonList(), loadBranches(ctx)]);
                }
              },
            }),
          ]),
        ]))
      : [el("p", { className: "muted-text", text: "No frozen snapshots yet — click Freeze Snapshot to checkpoint SQLite WAL state." })];

    body.push(el("div", { className: "list-scroll" }, snapList));

    return card(
      `Time-Machine: Freeze / Fork / Replay / Diff (${snaps.length})`,
      el("button", { type: "button", className: "btn btn-sm", text: "Refresh", onClick: () => loadBranches(ctx) }),
      body,
      { "data-testid": "time-machine-card" },
    );
  }

  // ---- Track 3: Interactive Live Step-Pause Queue ----
  function renderStepQueueCard(ctx) {
    const { el, card, postJson, toast } = ctx;
    const aut = ctx.getAutomaton();
    const breaks = trackState.stepQueue;
    const pausedCount = breaks.filter((b) => b.status === "paused").length;

    const toolIn = el("input", { className: "input", type: "text", value: "Bash", placeholder: "Tool name", "data-testid": "sq-tool" });
    const reasonIn = el("input", { className: "input", type: "text", value: "Manual step-over inspection", placeholder: "Pause reason", "data-testid": "sq-reason" });
    const modeSel = el("select", { className: "select", "aria-label": "Step mode" },
      ["step-over", "step-into", "step-out", "continue"].map((m) => el("option", { value: m, text: m })),
    );

    const resolveBreak = async (brk, resolution) => {
      const payload = {
        breakId: brk.breakId,
        resolution,
        stepMode: brk.stepMode || "step-over",
        ...(resolution === "mutate" ? { mutatedInput: { dryRun: true, auditedBy: "hollow-study" } } : {}),
        note: `${resolution} via Hollow Study`,
      };
      const r = await postJson("sq-resolve", "/api/step/resume", payload);
      if (r && r.break) {
        toast(`Break ${brk.breakId}: ${r.break.status}`);
        await loadStepQueue(ctx);
      }
    };

    const items = breaks.length
      ? breaks.slice(0, 10).map((b) => {
          const isPaused = b.status === "paused";
          const statusCls = isPaused ? "badge-warn" : b.status === "denied" ? "badge-err" : b.status === "mutated" ? "badge-purple" : "badge-ok";
          const rows = [
            el("div", { className: "subcard-head" }, [
              el("span", { className: "mono-text", text: `${b.toolName} @ ${b.stateId} · ${b.breakId}` }),
              el("span", { className: "badge " + statusCls, text: b.status }),
            ]),
            el("p", { className: "muted-text", text: `${b.reason} (${b.sessionId})` }),
          ];
          if (isPaused) {
            rows.push(el("div", { className: "row-inline" }, [
              el("button", { type: "button", className: "btn btn-sm btn-success", "data-testid": "sq-approve-" + b.breakId, text: "Approve", onClick: () => resolveBreak(b, "approve") }),
              el("button", { type: "button", className: "btn btn-sm btn-warn", "data-testid": "sq-mutate-" + b.breakId, text: "Mutate & Resume", onClick: () => resolveBreak(b, "mutate") }),
              el("button", { type: "button", className: "btn btn-sm btn-danger", "data-testid": "sq-deny-" + b.breakId, text: "Deny", onClick: () => resolveBreak(b, "deny") }),
            ]));
          }
          return el("div", { className: "list-item-col" + (isPaused ? " is-paused" : ""), "data-testid": "sq-item-" + b.breakId }, rows);
        })
      : [el("p", { className: "muted-text", text: "Step-pause queue is clear. Click Simulate Pause or trigger a Claude hook breakpoint." })];

    return card(
      `Interactive Step-Pause Queue (${pausedCount} paused)`,
      el("span", { className: "badge " + (pausedCount > 0 ? "badge-warn" : "badge-ok"), text: pausedCount > 0 ? `${pausedCount} waiting` : "Clear" }),
      [
        el("div", { className: "form-grid" }, [toolIn, modeSel, reasonIn]),
        el("div", { className: "row-inline" }, [
          el("button", {
            type: "button", className: "btn btn-primary btn-sm", "data-testid": "btn-simulate-pause", text: "Simulate Pause",
            onClick: async () => {
              const r = await postJson("sq-pause", "/api/step/pause", {
                sessionId: "live-session",
                toolName: toolIn.value.trim() || "Bash",
                stateId: aut ? aut.currentState : "INIT",
                reason: reasonIn.value.trim() || "Interactive step breakpoint",
                toolInput: { command: "git status", dryRun: false },
                stepMode: modeSel.value,
              });
              if (r && r.break) {
                toast(`Paused ${r.break.toolName} (${r.break.breakId})`);
                await loadStepQueue(ctx);
              }
            },
          }),
          el("button", { type: "button", className: "btn btn-sm", text: "Refresh Queue", onClick: () => loadStepQueue(ctx) }),
        ]),
        el("div", { className: "list-scroll" }, items),
      ],
      { "data-testid": "step-queue-card" },
    );
  }

  // ---- Track 4: OMC Multi-Feature Combos ----
  function renderCombosCard(ctx) {
    const { el, card, postJson, toast } = ctx;
    const combos = trackState.combos;

    const gridBody = combos.length
      ? el("div", { className: "preset-card-grid" }, combos.map((c) => {
          const last = trackState.comboRuns.get(c.comboId);
          const cardKids = [
            el("strong", { text: c.name }),
            el("div", { className: "chip-row" }, (c.components || []).map((comp) => el("span", { className: "badge badge-purple", text: comp }))),
            el("p", { className: "preset-card-desc", text: c.description }),
          ];
          if (last) {
            cardKids.push(el("div", { className: "result-banner is-ok", "data-testid": "combo-result-" + c.comboId }, [
              el("span", { text: `${last.stepsExecuted} steps · ${last.breakpointsEncountered} BP hit · ${last.runId}` }),
            ]));
          }
          cardKids.push(el("button", {
            type: "button", className: "btn btn-sm btn-primary", "data-testid": "btn-run-combo-" + c.comboId, text: "Run Combo",
            onClick: async () => {
              const r = await postJson("omc-combo-run", "/api/omc/combos/run", { comboId: c.comboId });
              if (r && r.automaton) {
                trackState.comboRuns.set(c.comboId, r);
                toast(`Combo executed: ${r.stepsExecuted} steps, ${r.breakpointsEncountered} BP hit`);
                await ctx.loadAutomatonList();
                ctx.renderOmcTab();
              }
            },
          }));
          return el("div", { className: "preset-card", "data-testid": "combo-card-" + c.comboId }, cardKids);
        }))
      : el("p", { className: "muted-text", text: "Loading OMC multi-feature combos…" });

    return card(
      `OMC Multi-Feature Combos (${combos.length})`,
      el("span", { className: "badge badge-purple", text: "1-Click E2E" }),
      gridBody,
      { "data-testid": "omc-combos-card" },
    );
  }

  // ---- TAB 4: CDP X-Ray, Harnesses & Handoffs ----
  function renderXrayTab(ctx) {
    const { el, card, kpi, postJson, toast, clear } = ctx;
    const host = document.getElementById("panel-xray");
    if (!host) return;
    clear(host);

    const hChips = el("div", { className: "chip-row" });
    if (trackState.harnesses && trackState.harnesses.harnesses) {
      for (const [id, info] of Object.entries(trackState.harnesses.harnesses)) {
        hChips.appendChild(el("span", { className: "badge " + (info.detected ? "badge-ok" : "badge-warn"), text: `${id}: ${info.detected ? (info.version || "ready").slice(0, 18) : "missing"}` }));
      }
    } else hChips.appendChild(el("span", { className: "muted-text", text: "Probing 6 harnesses…" }));
    host.appendChild(card("6-Harness Live Probe", el("button", { type: "button", className: "btn btn-sm", text: "Re-Probe", onClick: () => loadXrayData(ctx, true) }), hChips));

    const ha = trackState.hookAudit;
    host.appendChild(card("Workspace Hook Audit",
      el("span", { className: "badge " + (ha && ha.healthy ? "badge-ok" : "badge-warn"), text: ha ? (ha.healthy ? "Healthy" : "Issues") : "Pending" }),
      el("p", { className: "muted-text", text: ha ? `Files: ${ha.filesScanned} · Hooks: ${ha.totalHooks} · Mods: ${ha.totalMods} · Errors: ${ha.summary.errors} · Warnings: ${ha.summary.warnings}` : "Loading audit…" }),
    ));

    const base = window.location.origin + "/";
    const xrayUrl = el("input", { className: "input", type: "url", value: base, "data-testid": "xray-url" });
    const diffUrl = el("input", { className: "input", type: "url", value: base, placeholder: "Candidate URL" });
    const xBody = [
      el("div", { className: "form-grid" }, [xrayUrl, diffUrl]),
      el("div", { className: "row-inline" }, [
        el("button", {
          type: "button", className: "btn btn-primary btn-sm", "data-testid": "btn-run-xray", text: "Run Live CDP X-Ray",
          onClick: async () => {
            toast("Running Chrome CDP X-Ray…");
            const r = await postJson("cdp-xray", "/api/cdp/xray", { url: xrayUrl.value.trim(), includeCompact: true });
            if (r) { trackState.xrayResult = r; toast("CDP X-Ray complete"); renderXrayTab(ctx); }
          },
        }),
        el("button", {
          type: "button", className: "btn btn-sm", text: "Run A/B Visual Diff",
          onClick: async () => {
            toast("Running Twin A/B Diff…");
            const r = await postJson("cdp-diff", "/api/cdp/diff", { baselineUrl: xrayUrl.value.trim(), candidateUrl: diffUrl.value.trim() });
            if (r) { trackState.diffResult = r; toast(r.regressionDetected ? "Regression detected" : "Zero regressions"); renderXrayTab(ctx); }
          },
        }),
      ]),
    ];
    if (trackState.xrayResult && trackState.xrayResult.desktop) {
      const a = trackState.xrayResult.desktop.audit, f = trackState.xrayResult.findings;
      xBody.push(el("div", { className: "kpi-grid" }, [
        kpi(trackState.xrayResult.metrics.nodes, "DOM Nodes"), kpi(a.overflowOffenders, "Overflow"),
        kpi(a.lowContrastRisks, "Contrast Risks"), kpi(a.smallHitTargets, "Small Hits"),
        kpi(f.consoleErrors.length + f.pageErrors.length, "Runtime Errors"),
      ]));
    }
    if (trackState.diffResult) xBody.push(el("pre", { className: "code-block", text: JSON.stringify(trackState.diffResult.deltas, null, 2) }));
    host.appendChild(card("Live CDP Visual X-Ray Runner", null, xBody));

    const hoItems = trackState.handoffs.length
      ? trackState.handoffs.slice(0, 10).map((h) => el("div", { className: "list-item" }, [
          el("span", { className: "mono-text", text: `${h.loopId} #${h.iteration} · ${h.phase}` }),
          el("span", { className: "badge " + (h.passed ? "badge-ok" : "badge-err"), text: h.passed ? "PASS" : h.defectCount + " defects" }),
        ]))
      : [el("p", { className: "muted-text", text: "No dev-loop handoffs recorded yet." })];
    host.appendChild(card(`Ping-Pong Handoff Feed (${trackState.handoffs.length})`, null, el("div", { className: "list-scroll" }, hoItems)));
  }

  window.DebuggerTracks = {
    trackState,
    updatePausedBadge,
    loadBranches,
    loadStepQueue,
    loadCombos,
    loadXrayData,
    renderTimeMachineCard,
    renderStepQueueCard,
    renderCombosCard,
    renderXrayTab,
  };
})();
