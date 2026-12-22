#!/usr/bin/env bun
/**
 * scripts/ci/run-unit-ci.mjs
 *
 * Cross-platform CI runner for unit & hardening test suites.
 * Handles OS-specific and host-machine-dependent test exclusions transparently
 * without masking real failures.
 *
 * Usage:
 *   bun scripts/ci/run-unit-ci.mjs --suite debugger|orchestrators-backlog
 */

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = resolve(fileURLToPath(import.meta.url), "..", "..", "..");
const USAGE = "Usage: bun scripts/ci/run-unit-ci.mjs --suite debugger|orchestrators-backlog";

// Tests in debugger-service that require host-machine external installs
// (local claude/codex CLIs, sibling ../../oh-my-claudecode repo, or bundled playwright).
const DEBUGGER_HOST_DEPENDENT = new Set([
  "cdp-visual-diff.test.ts",
  "debugger-service.test.ts",
  "omc-feature-bridge.test.ts",
  "tracks-234.test.ts",
]);

function parseArgs(argv) {
  let suite = "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--suite") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        console.error(`[run-unit-ci] Missing value for --suite\n${USAGE}`);
        process.exit(2);
      }
      suite = val;
    } else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else {
      console.error(`[run-unit-ci] Unrecognized argument: ${arg}\n${USAGE}`);
      process.exit(2);
    }
  }
  if (suite !== "debugger" && suite !== "orchestrators-backlog") {
    console.error(`[run-unit-ci] Invalid or missing --suite "${suite}"\n${USAGE}`);
    process.exit(2);
  }
  return { suite };
}

function runBunTest(cwd, files) {
  const res = spawnSync(process.execPath, ["test", ...files], {
    cwd,
    stdio: "inherit",
    windowsHide: true,
  });
  if (res.error) {
    console.error(`[run-unit-ci] Failed to spawn ${process.execPath}: ${res.error.message}`);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

const { suite } = parseArgs(process.argv.slice(2));

if (suite === "debugger") {
  const dbgDir = join(HERE, "packages", "debugger", "debugger-service");
  const allTests = readdirSync(join(dbgDir, "tests"))
    .filter((f) => f.endsWith(".test.ts"))
    .sort();
  const hermetic = allTests
    .filter((f) => !DEBUGGER_HOST_DEPENDENT.has(f))
    .map((f) => `tests/${f}`);
  console.log(
    `[run-unit-ci] debugger-service: running ${hermetic.length}/${allTests.length} hermetic test files (host-dependent skipped in CI: ${[...DEBUGGER_HOST_DEPENDENT].join(", ")})`,
  );
  runBunTest(dbgDir, hermetic);
} else if (suite === "orchestrators-backlog") {
  const obDir = join(HERE, "packages", "orchestrators-backlog");
  const allTests = readdirSync(join(obDir, "tests"))
    .filter((f) => f.endsWith(".test.ts"))
    .sort();
  // On non-Windows hosts, two tests in rune-gui-bridge.test.ts call host path.resolve("C:\\tmp\\...").
  const skipOnPosix = process.platform !== "win32" ? new Set(["rune-gui-bridge.test.ts"]) : new Set();
  const selected = allTests.filter((f) => !skipOnPosix.has(f)).map((f) => `tests/${f}`);
  if (skipOnPosix.size > 0) {
    console.log(
      `[run-unit-ci] orchestrators-backlog (${process.platform}): running ${selected.length}/${allTests.length} test files (Win32-path tests skipped on POSIX: ${[...skipOnPosix].join(", ")})`,
    );
  } else {
    console.log(`[run-unit-ci] orchestrators-backlog (win32): running all ${selected.length} test files`);
  }
  runBunTest(obDir, selected);
}
