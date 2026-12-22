import crypto from "node:crypto";
import { redactSecrets } from "../../../packages/core-model/src/redact-secrets.ts";
import { collectEnvironment, finish, summarizeMs } from "./lib.mjs";

const SIZES = [
  { bytes: 1024, label: "1 KiB" },
  { bytes: 16 * 1024, label: "16 KiB" },
  { bytes: 64 * 1024, label: "64 KiB" },
  { bytes: 256 * 1024, label: "256 KiB" },
  { bytes: 1024 * 1024, label: "1 MiB" },
];
const WARMUP_ITERATIONS = 3;
const REPETITIONS = 20;

const SECRET_BODY = "SENSITIVE_PEM_BODY_DO_NOT_LEAK";
const VECTORS = [
  {
    name: "pem-unclosed",
    description: "Repeated unclosed private-key BEGIN headers (worst-case PEM header scan path).",
    unit: "-----BEGIN RSA " + "PRIVATE KEY-----\n",
    verify(output) {
      return !output.includes("PRIVATE KEY") && !output.includes("-----BEGIN");
    },
  },
  {
    name: "pem-closed",
    description: "Repeated closed private-key blocks with sensitive bodies replaced by [REDACTED:PEM_KEY].",
    unit: "-----BEGIN RSA " + "PRIVATE KEY-----\n" + SECRET_BODY + "\n-----END RSA " + "PRIVATE KEY-----\n",
    verify(output) {
      return !output.includes("PRIVATE KEY") && !output.includes(SECRET_BODY) && output.includes("[REDACTED:PEM_KEY]");
    },
  },
  {
    name: "mixed-secrets",
    description: "Repeated mixed token-like strings (GitHub, Anthropic, OpenRouter, Bearer, env key, URL credentials, query secret) plus filler prose.",
    unit:
      `ghp_${"A".repeat(28)} ` +
      `sk-ant-${"N".repeat(20)} ` +
      `sk-or-v1-${"R".repeat(20)} ` +
      "Bearer bearer_secret_123 " +
      'PINCHTAB_TOKEN="pinchtab_secret" ' +
      "https://alice:hunter2@example.com/api " +
      "?api_key=query_secret " +
      "plain filler text for linear scanning.\n",
    verify(output) {
      const secrets = [
        `ghp_${"A".repeat(28)}`,
        `sk-ant-${"N".repeat(20)}`,
        `sk-or-v1-${"R".repeat(20)}`,
        "bearer_secret_123",
        "pinchtab_secret",
        "hunter2",
        "query_secret",
      ];
      return secrets.every((secret) => !output.includes(secret));
    },
  },
  {
    name: "bait-prefixes",
    description: "Repeated gate-triggering bait prefixes without well-formed complete secrets, stressing regex scans.",
    unit: 'PINCHTAB_TOKEN=" https://u:p@h ?api_key= Bearer sk- AKIA ',
    verify() {
      return true;
    },
  },
];

function makeInput(unit, targetBytes) {
  const unitBytes = Buffer.byteLength(unit, "utf8");
  if (unitBytes === 0) throw new Error("Adversarial vector unit must not be empty");
  const repeats = Math.ceil(targetBytes / unitBytes);
  const text = unit.repeat(repeats);
  const input = Buffer.from(text, "utf8").subarray(0, targetBytes).toString("utf8");
  if (Buffer.byteLength(input, "utf8") !== targetBytes) {
    throw new Error(`Unable to construct exact ${targetBytes}-byte ASCII input`);
  }
  return input;
}

function logLogSlope(points) {
  const xs = points.map((point) => Math.log(point.bytes));
  const ys = points.map((point) => Math.log(Math.max(point.medianMs, 1e-9)));
  const xMean = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  const yMean = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < xs.length; i += 1) {
    numerator += (xs[i] - xMean) * (ys[i] - yMean);
    denominator += (xs[i] - xMean) ** 2;
  }
  return denominator === 0 ? NaN : numerator / denominator;
}

export async function run() {
  const points = [];
  let allRedactionChecksPassed = true;
  let allOutputsDeterministic = true;

  for (const vector of VECTORS) {
    for (const size of SIZES) {
      const input = makeInput(vector.unit, size.bytes);
      for (let i = 0; i < WARMUP_ITERATIONS; i += 1) redactSecrets(input);

      const samplesMs = [];
      let firstOutput = null;
      let lastOutput = null;
      for (let i = 0; i < REPETITIONS; i += 1) {
        const t0 = performance.now();
        const output = redactSecrets(input);
        const elapsed = performance.now() - t0;
        samplesMs.push(elapsed);
        if (firstOutput === null) firstOutput = output;
        lastOutput = output;
      }

      if (lastOutput === null || firstOutput === null) throw new Error("No redaction output captured");
      const deterministic = firstOutput === lastOutput;
      if (!deterministic) allOutputsDeterministic = false;
      const redactionVerified = vector.verify(lastOutput);
      if (!redactionVerified) allRedactionChecksPassed = false;
      const outputBytes = Buffer.byteLength(lastOutput, "utf8");
      const outputSha256 = crypto.createHash("sha256").update(lastOutput, "utf8").digest("hex");

      points.push({
        vector: vector.name,
        description: vector.description,
        inputBytes: size.bytes,
        inputLabel: size.label,
        statsMs: summarizeMs(samplesMs),
        outputBytes,
        outputSha256,
        outputDeterministic: deterministic,
        redactionVerified,
        samplesMs,
      });
    }
  }

  const linearity = [];
  let allLinear = true;
  for (const vector of VECTORS) {
    const vectorPoints = points.filter((point) => point.vector === vector.name);
    const largePoints = vectorPoints.filter((point) => point.inputBytes >= 16 * 1024);
    const slopeLogLog = logLogSlope(
      largePoints.map((point) => ({ bytes: point.inputBytes, medianMs: point.statsMs.medianMs })),
    );
    const at16k = vectorPoints.find((point) => point.inputBytes === 16 * 1024);
    const at1m = vectorPoints.find((point) => point.inputBytes === 1024 * 1024);
    const at64k = vectorPoints.find((point) => point.inputBytes === 64 * 1024);
    const ratioPerByte = at16k && at1m
      ? (at1m.statsMs.medianMs / at1m.inputBytes) / (at16k.statsMs.medianMs / at16k.inputBytes)
      : NaN;
    const slopeOk = Number.isFinite(slopeLogLog) && slopeLogLog <= 1.5;
    const bound64kOk = at64k !== undefined && at64k.statsMs.medianMs < 20;
    const bound1mOk = at1m !== undefined && at1m.statsMs.medianMs < 250;
    const ok = slopeOk && bound64kOk && bound1mOk;
    if (!ok) allLinear = false;
    linearity.push({
      vector: vector.name,
      slopeLogLog16KiBTo1MiB: Number.isFinite(slopeLogLog) ? Math.round(slopeLogLog * 1000) / 1000 : null,
      perByteMsRatio1MiBVs16KiB: Number.isFinite(ratioPerByte) ? Math.round(ratioPerByte * 1000) / 1000 : null,
      medianMs16KiB: at16k?.statsMs.medianMs ?? null,
      medianMs64KiB: at64k?.statsMs.medianMs ?? null,
      medianMs1MiB: at1m?.statsMs.medianMs ?? null,
      thresholds: { maxSlopeLogLog: 1.5, maxMedianMs64KiB: 20, maxMedianMs1MiB: 250 },
      ok,
    });
  }

  const bySize = {};
  for (const size of SIZES) {
    const sizePoints = points.filter((point) => point.inputBytes === size.bytes);
    bySize[size.label] = {
      maxMedianMs: Math.max(...sizePoints.map((point) => point.statsMs.medianMs)),
      maxP95Ms: Math.max(...sizePoints.map((point) => point.statsMs.p95Ms)),
    };
  }

  const result = {
    id: "M-REDACT-SCALE",
    title: "redactSecrets runtime scaling across adversarial inputs from 1 KiB to 1 MiB",
    status: "measured",
    ok: allRedactionChecksPassed && allOutputsDeterministic && allLinear,
    environment: collectEnvironment(),
    protocol: {
      implementation: "packages/core-model/src/redact-secrets.ts redactSecrets",
      inputSizesBytes: SIZES.map((size) => size.bytes),
      adversarialVectors: VECTORS.map((vector) => ({ name: vector.name, description: vector.description })),
      warmupIterations: WARMUP_ITERATIONS,
      repetitions: REPETITIONS,
      timingSource: "performance.now() around redactSecrets(input); output hashing and length accounting happen outside the timed region.",
      statistics: "median and p95 (R type 7) over per-call samples",
    },
    points,
    linearity,
    summary: {
      measuredPoints: points.length,
      allRedactionChecksPassed,
      allOutputsDeterministic,
      noCatastrophicBacktracking: allLinear,
      bySize,
    },
  };
  return result;
}

if (import.meta.main) {
  await finish(await run());
}
