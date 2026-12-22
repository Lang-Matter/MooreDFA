#!/usr/bin/env bun
/**
 * Install the moore-automaton OpenCode v2 plugin directory into `<config>/plugins/moore-automaton/`.
 * OpenCode 2.x auto-discovers `<config>/plugins/<dir>/index.ts`; `opencode.jsonc` is never edited.
 *
 * Usage:
 *   bun scripts/install-opencode.ts
 *   bun scripts/install-opencode.ts --config-dir <dir>
 *   bun scripts/install-opencode.ts --force
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function argValue(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1]!;
  return fallback;
}

function envFlag(value: string | undefined): boolean {
  if (value === undefined || value === "") return false;
  return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function sha256(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).replace(/\\/g, "/"));
  }
  return out;
}

function readPackageVersion(): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim().length > 0) return parsed.version.trim();
  } catch {}
  throw new Error("Unable to read moore-automaton plugin version from package.json");
}

const pluginVersion = readPackageVersion();
const repoRoot = path.resolve(import.meta.dir, "..");
const sourceDir = path.join(repoRoot, "opencode");
const configDir = path.resolve(argValue("--config-dir", path.join(os.homedir(), ".config", "opencode")));
const pluginsDir = path.join(configDir, "plugins");
const destination = path.join(pluginsDir, "moore-automaton");
const force = process.argv.includes("--force");
const screenshotsDisabled = envFlag(process.env.MOORE_SCREENSHOTS_DISABLED);

if (!fs.existsSync(sourceDir)) {
  console.error(JSON.stringify({ ok: false, error: `source plugin dir missing: ${sourceDir}` }));
  process.exit(1);
}

if (screenshotsDisabled) {
  console.error(
    `notice: MOORE_SCREENSHOTS_DISABLED is set; installing without overwriting installed files modified since the previous install${force ? " (--force: overwriting)" : " (use --force to overwrite)"}`,
  );
}

fs.mkdirSync(pluginsDir, { recursive: true });
fs.mkdirSync(destination, { recursive: true });

let previousHashes: Record<string, string> | null = null;
try {
  const prev = JSON.parse(fs.readFileSync(path.join(destination, "install.json"), "utf8"));
  if (prev && typeof prev.fileHashes === "object" && prev.fileHashes !== null) {
    previousHashes = prev.fileHashes as Record<string, string>;
  }
} catch {}

const sourceFiles = listFiles(sourceDir).sort();
const protectedMode = screenshotsDisabled && !force;
const skippedModified: string[] = [];

// Copy file-by-file instead of deleting the directory first: an OpenCode host may hold a handle
// or watch the installed plugin directory, making rmdir fail with EBUSY/EPERM.
try {
  for (const rel of sourceFiles) {
    const sourceFile = path.join(sourceDir, rel);
    const destFile = path.join(destination, rel);
    if (protectedMode && fs.existsSync(destFile)) {
      const destHash = sha256(destFile);
      const prevHash = previousHashes?.[rel];
      if (prevHash !== undefined) {
        if (destHash !== prevHash) {
          skippedModified.push(rel);
          continue;
        }
      } else if (destHash !== sha256(sourceFile)) {
        // No baseline hash recorded by the previous install: keep the existing file.
        skippedModified.push(rel);
        continue;
      }
    }
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    fs.copyFileSync(sourceFile, destFile);
  }
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: `copy failed: ${err instanceof Error ? err.message : String(err)}`,
      sourceDir,
      destination,
    }),
  );
  process.exit(1);
}

// Remove stale files that no longer exist in the source bundle (best-effort; ignore locked entries).
// Skipped in protected mode so locally modified files are never removed.
if (!protectedMode) {
  try {
    const sourceSet = new Set(sourceFiles);
    sourceSet.add("install.json");
    for (const rel of listFiles(destination)) {
      if (!sourceSet.has(rel)) {
        try {
          fs.rmSync(path.join(destination, rel), { force: true });
        } catch {}
      }
    }
  } catch {}
}

const files = listFiles(destination).sort();
const fileHashes: Record<string, string> = {};
const skippedModifiedSet = new Set(skippedModified);
for (const rel of files) {
  if (rel === "install.json") continue;
  try {
    if (skippedModifiedSet.has(rel)) {
      // Never promote a skipped locally modified file's hash to the trusted baseline, or a
      // later protected run would see it as unmodified and overwrite it. Retain the previous
      // baseline, or fall back to the source hash when no baseline existed.
      fileHashes[rel] = previousHashes?.[rel] ?? sha256(path.join(sourceDir, rel));
    } else {
      fileHashes[rel] = sha256(path.join(destination, rel));
    }
  } catch {}
}
const installInfo = {
  pluginId: "moore-automaton",
  version: pluginVersion,
  installedAt: new Date().toISOString(),
  sourceDir: sourceDir.replace(/\\/g, "/"),
  destination: destination.replace(/\\/g, "/"),
  entry: path.join(destination, "index.ts").replace(/\\/g, "/"),
  files,
  fileHashes,
  screenshotsDisabled,
  skippedModified,
  configFileTouched: false,
};
fs.writeFileSync(path.join(destination, "install.json"), JSON.stringify(installInfo, null, 2) + "\n", "utf8");
console.log(JSON.stringify({ ok: true, ...installInfo }, null, 2));
