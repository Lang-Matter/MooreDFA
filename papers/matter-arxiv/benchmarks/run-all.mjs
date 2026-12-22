#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";
import {
  BENCH_DIR,
  REPO_ROOT,
  RESULTS_DIR,
  collectEnvironment,
  resultPathFor,
  writeJson,
} from "./lib.mjs";

const BENCHMARKS = [
  { id: "M-COLANG-PERF", script: "colang-perf.mjs" },
  { id: "M-REDACT-SCALE", script: "redact-scale.mjs" },
  { id: "M-IMAGE-DEDUP", script: "image-dedup.mjs" },
  { id: "M-OVERHEAD", script: "overhead.mjs" },
  { id: "M-ADAPTER-FIDELITY", script: "adapter-fidelity.mjs" },
];

function fmt(value, digits = 3) {
  if (value === null || value === undefined || Number.isNaN(value)) return "n/a";
  return Number(value).toFixed(digits);
}

function fmtInt(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "n/a";
  return new Intl.NumberFormat("en-US").format(value);
}

function markdownForColang(result) {
  const lines = [];
  lines.push("### M-COLANG-PERF — compile + SHA-256 identity latency");
  lines.push("");
  lines.push(`Status: **${result.status}** (ok=${result.ok}) · evidence: \`benchmarks/results/m-colang-perf.json\``);
  lines.push("");
  lines.push("| States | Transitions | Source bytes | Median ms | p95 ms | Identity (first 16 hex) |");
  lines.push("| ---: | ---: | ---: | ---: | ---: | --- |");
  for (const point of result.points) {
    lines.push(
      `| ${point.states} | ${point.transitions} | ${fmtInt(point.sourceBytes)} | ${fmt(point.statsMs.medianMs, 4)} | ${fmt(point.statsMs.p95Ms, 4)} | \`${point.identity.slice(0, 16)}\` |`,
    );
  }
  lines.push("");
  lines.push(
    `All ${result.points.length} points compiled with \`ok:true\`; ${result.summary.maxStatesTested} states / ${result.summary.maxTransitionsTested} transitions in ${fmtInt(result.summary.maxPoint.sourceBytes)} source bytes at median ${fmt(result.summary.maxPoint.medianMs, 4)} ms / p95 ${fmt(result.summary.maxPoint.p95Ms, 4)} ms.`,
  );
  lines.push("");
  return lines;
}

function markdownForRedact(result) {
  const lines = [];
  lines.push("### M-REDACT-SCALE — redaction runtime curve");
  lines.push("");
  lines.push(`Status: **${result.status}** (ok=${result.ok}) · evidence: \`benchmarks/results/m-redact-scale.json\``);
  lines.push("");
  lines.push("| Vector | Size | Median ms | p95 ms | Output bytes | Output SHA-256 (first 16 hex) |");
  lines.push("| --- | ---: | ---: | ---: | ---: | --- |");
  for (const point of result.points) {
    lines.push(
      `| ${point.vector} | ${point.inputLabel} | ${fmt(point.statsMs.medianMs, 4)} | ${fmt(point.statsMs.p95Ms, 4)} | ${fmtInt(point.outputBytes)} | \`${point.outputSha256.slice(0, 16)}\` |`,
    );
  }
  lines.push("");
  lines.push("Linearity checks (16 KiB → 1 MiB log-log slope; thresholds slope ≤ 1.5, 64 KiB median < 20 ms, 1 MiB median < 250 ms):");
  lines.push("");
  lines.push("| Vector | Log-log slope | Per-byte ratio 1 MiB/16 KiB | Median 64 KiB ms | Median 1 MiB ms | OK |");
  lines.push("| --- | ---: | ---: | ---: | ---: | --- |");
  for (const entry of result.linearity) {
    lines.push(
      `| ${entry.vector} | ${fmt(entry.slopeLogLog16KiBTo1MiB, 3)} | ${fmt(entry.perByteMsRatio1MiBVs16KiB, 3)} | ${fmt(entry.medianMs64KiB, 4)} | ${fmt(entry.medianMs1MiB, 4)} | ${entry.ok} |`,
    );
  }
  lines.push("");
  lines.push(`All outputs deterministic: ${result.summary.allOutputsDeterministic}; no catastrophic backtracking: ${result.summary.noCatastrophicBacktracking}.`);
  lines.push("");
  return lines;
}

function markdownForImages(result) {
  const lines = [];
  lines.push("### M-IMAGE-DEDUP — SQLite State Image footprint");
  lines.push("");
  lines.push(`Status: **${result.status}** (ok=${result.ok}) · evidence: \`benchmarks/results/m-image-dedup.json\``);
  lines.push("");
  lines.push("| Images | Baseline DB bytes | Final DB bytes | Delta DB bytes | DB bytes/image | Config layer digests | Naive config bytes | Stored config bytes | Config savings bytes | Stored unique layer bytes |");
  lines.push("| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const point of result.points) {
    lines.push(
      `| ${point.imagesPerMachine} | ${fmtInt(point.baseline.dbBytes)} | ${fmtInt(point.final.dbBytes)} | ${fmtInt(point.deltaDbBytes)} | ${fmt(point.dbBytesPerImage, 1)} | ${point.distinctConfigDigests} | ${fmtInt(point.layerDeduplication.naiveConfigLayerBytes)} | ${fmtInt(point.layerDeduplication.storedConfigLayerBytes)} | ${fmtInt(point.layerDeduplication.configSavingsBytes)} | ${fmtInt(point.layerDeduplication.storedUniqueLayerBytes)} |`,
    );
  }
  lines.push("");
  const hundred = result.points.find((point) => point.imagesPerMachine === 100);
  if (hundred) {
    lines.push(
      `At 100 images: ${hundred.distinctConfigDigests} config layer stored once (${fmtInt(hundred.layerDeduplication.storedConfigLayerBytes)} B vs ${fmtInt(hundred.layerDeduplication.naiveConfigLayerBytes)} B naive; ${fmtInt(hundred.layerDeduplication.configSavingsBytes)} B saved), while all-layer logical bytes are ${fmtInt(hundred.layerDeduplication.naiveAllLayerBytes)} naive vs ${fmtInt(hundred.layerDeduplication.storedUniqueLayerBytes)} stored unique. Final SQLite DB: ${fmtInt(hundred.final.dbBytes)} B (${fmt(hundred.dbBytesPerImage, 1)} B/image).`,
    );
  }
  lines.push("");
  lines.push("Caveats:");
  for (const caveat of result.caveats) lines.push(`- ${caveat}`);
  lines.push("");
  return lines;
}

function markdownForOverhead(result) {
  const lines = [];
  lines.push("### M-OVERHEAD — local loopback microbenchmark");
  lines.push("");
  lines.push(`Status: **${result.status}** (scope=${result.scope}, ok=${result.ok}) · evidence: \`benchmarks/results/m-overhead.json\``);
  lines.push("");
  lines.push("| Variant | Median ms | p95 ms | Median µs | p95 µs | Description |");
  lines.push("| --- | ---: | ---: | ---: | ---: | --- |");
  for (const variant of result.variants) {
    lines.push(
      `| \`${variant.name}\` | ${fmt(variant.statsMs.medianMs, 4)} | ${fmt(variant.statsMs.p95Ms, 4)} | ${fmt(variant.statsUs.medianUs, 1)} | ${fmt(variant.statsUs.p95Us, 1)} | ${variant.description} |`,
    );
  }
  lines.push("");
  lines.push("| Delta | Median Δ ms | Median Δ µs | p95 Δ ms | p95 Δ µs |");
  lines.push("| --- | ---: | ---: | ---: | ---: |");
  for (const entry of result.deltas) {
    lines.push(
      `| \`${entry.to}\` − \`${entry.from}\` | ${fmt(entry.medianDeltaMs, 4)} | ${fmt(entry.medianDeltaUs, 1)} | ${fmt(entry.p95DeltaMs, 4)} | ${fmt(entry.p95DeltaUs, 1)} |`,
    );
  }
  lines.push("");
  lines.push("Limitations:");
  for (const limitation of result.limitations) lines.push(`- ${limitation}`);
  lines.push("");
  return lines;
}

function markdownForAdapter(result) {
  return [
    "### M-ADAPTER-FIDELITY — not measured",
    "",
    `Status: **${result.status}** (measured=${result.measured}) · evidence: \`benchmarks/results/m-adapter-fidelity.json\``,
    "",
    `Limitation: ${result.limitation}`,
    "",
    `Required for verification: ${result.requiredForVerification.join("; ")}`,
    "",
  ];
}

function buildMarkdown(environment, results, runnerLog) {
  const lines = [];
  lines.push("# Matter Core and Moore Colang v0 — benchmark summary");
  lines.push("");
  lines.push("Generated by `bun papers/matter-arxiv/benchmarks/run-all.mjs`.");
  lines.push("");
  lines.push("## Environment");
  lines.push("");
  lines.push(`- Date (UTC): \`${environment.date}\``);
  lines.push(`- Commit: \`${environment.commitSha}\` (branch \`${environment.branch}\`)`);
  lines.push(`- Bun: \`${environment.bunVersion}\``);
  lines.push(`- OS: \`${environment.platform} ${environment.osRelease}\` (\`${environment.osVersion}\`)`);
  lines.push(`- CPU: \`${environment.cpuModel}\` (${environment.cpuCount} logical cores)`);
  lines.push(`- Arch: \`${environment.arch}\``);
  lines.push(`- Total memory: ${fmtInt(environment.totalMemoryBytes)} bytes`);
  lines.push("");
  lines.push("## Commands");
  lines.push("");
  lines.push("```bash");
  lines.push("bun papers/matter-arxiv/benchmarks/run-all.mjs");
  lines.push("bun papers/matter-arxiv/verify-paper.mjs");
  lines.push("```");
  lines.push("");
  lines.push("Individual scripts: `bun papers/matter-arxiv/benchmarks/<script>.mjs` (see `benchmarks/README.md`).");
  lines.push("");

  for (const { id } of BENCHMARKS) {
    const result = results[id];
    if (!result) {
      lines.push(`### ${id}`);
      lines.push("");
      lines.push("Not run or result missing.");
      lines.push("");
      continue;
    }
    if (id === "M-COLANG-PERF") lines.push(...markdownForColang(result));
    else if (id === "M-REDACT-SCALE") lines.push(...markdownForRedact(result));
    else if (id === "M-IMAGE-DEDUP") lines.push(...markdownForImages(result));
    else if (id === "M-OVERHEAD") lines.push(...markdownForOverhead(result));
    else if (id === "M-ADAPTER-FIDELITY") lines.push(...markdownForAdapter(result));
  }

  lines.push("## Runner log");
  lines.push("");
  for (const entry of runnerLog) {
    lines.push(`- \`${entry.script}\`: exit=${entry.exitCode}${entry.error ? ` — ${entry.error}` : ""}`);
  }
  lines.push("");
  return lines.join("\n");
}

async function runScript(script) {
  const scriptPath = path.join(BENCH_DIR, script);
  const proc = Bun.spawn([process.execPath, scriptPath], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

fs.mkdirSync(RESULTS_DIR, { recursive: true });
const runnerLog = [];
const results = {};
let allOk = true;

for (const { id, script } of BENCHMARKS) {
  const started = Date.now();
  const outcome = await runScript(script);
  const elapsedMs = Date.now() - started;
  const resultFile = resultPathFor(id);
  let result = null;
  let error = null;
  if (outcome.exitCode !== 0) {
    error = `exit code ${outcome.exitCode}: ${outcome.stderr.trim() || outcome.stdout.trim()}`;
  }
  if (fs.existsSync(resultFile)) {
    try {
      result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
      results[id] = result;
      if (result.ok === false) allOk = false;
    } catch (parseError) {
      error = `failed to parse ${resultFile}: ${parseError instanceof Error ? parseError.message : String(parseError)}`;
    }
  } else {
    error = error ?? `missing result file ${resultFile}`;
  }
  if (outcome.exitCode !== 0) allOk = false;
  runnerLog.push({
    id,
    script,
    exitCode: outcome.exitCode,
    elapsedMs,
    stdout: outcome.stdout.trim(),
    stderr: outcome.stderr.trim(),
    error,
  });
  console.log(
    `${id}: exit=${outcome.exitCode} elapsed=${elapsedMs}ms${error ? ` error=${error}` : ""}`,
  );
}

const environment = collectEnvironment();
writeJson(path.join(RESULTS_DIR, "environment.json"), environment);
const summary = {
  generatedAt: new Date().toISOString(),
  environment,
  commands: ["bun papers/matter-arxiv/benchmarks/run-all.mjs", "bun papers/matter-arxiv/verify-paper.mjs"],
  allOk,
  runnerLog,
  resultFiles: BENCHMARKS.map(({ id }) => `benchmarks/results/${id.toLowerCase()}.json`),
  results,
};
writeJson(path.join(RESULTS_DIR, "summary.json"), summary);
const markdown = buildMarkdown(environment, results, runnerLog);
fs.writeFileSync(path.join(RESULTS_DIR, "summary.md"), markdown, "utf8");

console.log(`Wrote ${path.relative(REPO_ROOT, path.join(RESULTS_DIR, "summary.json"))} and summary.md`);
if (!allOk) process.exit(1);
