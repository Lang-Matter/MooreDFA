#!/usr/bin/env bun
/**
 * Moore Automaton OpenCode sidecar entry (`bun opencode/main.ts`).
 * Loopback-only HTTP service on 127.0.0.1:4139 by default.
 */
import { loadConfig } from "./lib/config.ts";
import { startSidecarServer } from "./lib/sidecar.ts";

const config = loadConfig(process.env);
const handle = startSidecarServer(config);

console.log(
  JSON.stringify(
    {
      service: "moore-automaton-opencode-sidecar",
      url: handle.url,
      pid: process.pid,
      mooreBaseUrl: config.mooreBaseUrl,
      screenshotRepo: config.screenshotRepo,
      publishMode: config.publishMode,
      captureMode: config.captureMode,
      dataDir: config.dataDir,
    },
    null,
    2,
  ),
);

const shutdown = () => {
  try {
    handle.stop();
  } catch {}
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
