#!/usr/bin/env bun
import { resolve } from "node:path";
const target = resolve(import.meta.dir, "..", "..", "..", "debugger-service", "hooks", "moore-c4-mcp.mjs");
await import(target);
