import { clearDiscoveryCache, discoverHarnesses } from "../src/harness-discovery.ts";

const json = process.argv.includes("--json");
const refresh = process.argv.includes("--refresh") || true;
if (refresh) clearDiscoveryCache();

const result = await discoverHarnesses({ refresh, includeVersions: !process.argv.includes("--no-versions") });

if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(
    `Discovered ${result.summary.total} harnesses in ${result.durationMs}ms ` +
      `(${result.summary.supported} supported, ${result.summary.unsupported} unsupported, ` +
      `${result.summary.running} running)`,
  );
  for (const harness of result.harnesses) {
    const status = harness.supported ? "OK     " : "RED    ";
    const where = harness.surfaces.join("+") || "?";
    const run = harness.running ? "running" : harness.installed ? "idle" : "absent";
    const version = harness.version ? ` v${harness.version}` : "";
    console.log(`${status} ${harness.kind.padEnd(6)} ${harness.id.padEnd(28)} ${where.padEnd(12)} ${run.padEnd(8)}${version}  ${harness.name}`);
    if (harness.executables.length) console.log(`         bins: ${harness.executables.slice(0, 3).join(", ")}`);
    if (harness.processes.length) {
      const p = harness.processes[0];
      console.log(`         proc: ${p.surface} ${p.name}${p.pid ? ` pid=${p.pid}` : ""}${p.container ? ` container=${p.container}` : ""}${p.distro ? ` distro=${p.distro}` : ""}`);
    }
    if (harness.containers.length) console.log(`         containers: ${harness.containers.map((c) => c.name).join(", ")}`);
  }
  if (result.warnings.length) console.log("Warnings:\n  " + result.warnings.join("\n  "));
}
