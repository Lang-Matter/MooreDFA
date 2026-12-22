#!/usr/bin/env bun
import { resolve } from "node:path";
const target = resolve(import.meta.dir, "..", "..", "..", "debugger-service", "hooks", "harness-debug-bridge.mjs");
await import(target);
