import { collectEnvironment, finish } from "./lib.mjs";

export async function run() {
  return {
    id: "M-ADAPTER-FIDELITY",
    title: "Cross-harness hook event-translation accuracy and dropped-event rate",
    status: "not_measured",
    measured: false,
    ok: true,
    environment: collectEnvironment(),
    protocol: {
      intendedHarnesses: ["Claude Code", "Codex", "OpenCode", "Antigravity", "Turing"],
      intendedMeasurement:
        "Capture live hook event streams per harness, translate with Matter adapter/port layers, compare against ground-truth event logs, and report translation accuracy and dropped-event rate.",
    },
    limitation:
      "Live runs across Claude Code, Codex, OpenCode, Antigravity, and Turing are not feasible in this Linux/WSL authoring worktree: no authenticated multi-harness sessions or ground-truth live event logs were executed here. No accuracy or drop-rate numbers are fabricated or inferred from unit tests.",
    reason: "blocked on live multi-harness execution environment and instrumentation.",
    requiredForVerification: [
      "Controlled live hook event capture for each of the five harnesses.",
      "Independent ground-truth event logs or canonical event manifests.",
      "Documented adapter/port translation mapping per harness and dropped-event accounting.",
      "Raw logs stored alongside a reproducible harness runner and environment metadata.",
    ],
    evidence: [],
  };
}

if (import.meta.main) {
  await finish(await run());
}
