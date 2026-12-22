#!/usr/bin/env bun
/**
 * Version consistency gate and sync for scoped release trains.
 *
 * `--check` (read-only) verifies:
 *   - every manifest in the lockstep core runtime train shares the root package.json version;
 *   - every independent package's manifests (package.json, plugin.json, plugin.toml, ...) match
 *     that package's primary manifest without forcing unrelated packages to share a version;
 *   - derived runtime files contain no hardcoded SemVer string literals.
 *
 * Without `--check`, the script syncs secondary manifests and release-manifest.json from each
 * package's primary manifest (and the core train from root package.json).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_LITERAL_REGEX = /(["'`])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\1/g;
const TOML_VERSION_REGEX = /^(\s*version\s*=\s*")([^"]*)(".*)$/m;

function parseArgs(argv) {
  let check = false;
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") {
      check = true;
    } else if (arg === "--write" || arg === "--sync") {
      check = false;
    } else if (arg === "--root") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) {
        throw new Error("--root requires a directory path");
      }
      root = path.resolve(value);
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: bun scripts/sync-versions.mjs [--check] [--root <dir>]");
      process.exit(0);
    } else {
      throw new Error(`Unrecognized argument: ${arg}`);
    }
  }
  return { check, root };
}

function readJsonFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${filePath}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
}

function readManifestVersion(filePath, format) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${filePath}: manifest not found`);
  }
  if (format === "json") {
    const data = readJsonFile(filePath);
    if (typeof data?.version !== "string" || data.version.trim() === "") {
      throw new Error(`${filePath}: missing string "version" field`);
    }
    return data.version;
  }
  if (format === "toml") {
    const text = fs.readFileSync(filePath, "utf8");
    const match = TOML_VERSION_REGEX.exec(text);
    if (!match) {
      throw new Error(`${filePath}: missing TOML "version" field`);
    }
    return match[2];
  }
  throw new Error(`${filePath}: unsupported manifest format "${format}"`);
}

function writeManifestVersion(filePath, format, version) {
  if (format === "json") {
    const data = readJsonFile(filePath);
    if (data.version === version) return false;
    data.version = version;
    fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    return true;
  }
  if (format === "toml") {
    const text = fs.readFileSync(filePath, "utf8");
    const match = TOML_VERSION_REGEX.exec(text);
    if (!match) {
      throw new Error(`${filePath}: missing TOML "version" field`);
    }
    if (match[2] === version) return false;
    const next = text.replace(TOML_VERSION_REGEX, `$1${version}$3`);
    fs.writeFileSync(filePath, next, "utf8");
    return true;
  }
  throw new Error(`${filePath}: unsupported manifest format "${format}"`);
}

function findSemverLiterals(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    SEMVER_LITERAL_REGEX.lastIndex = 0;
    let match;
    while ((match = SEMVER_LITERAL_REGEX.exec(lines[i])) !== null) {
      hits.push({ line: i + 1, value: match[2] });
    }
  }
  return hits;
}

function validateDerived(root, baseDir, derivedFiles, errors) {
  let checked = 0;
  for (const rel of derivedFiles ?? []) {
    const filePath = path.resolve(baseDir, rel);
    const display = path.relative(root, filePath).replace(/\\/g, "/");
    if (!fs.existsSync(filePath)) {
      errors.push(`${display}: derived version file not found`);
      continue;
    }
    checked++;
    for (const hit of findSemverLiterals(filePath)) {
      errors.push(`${display}:${hit.line}: hardcoded SemVer literal "${hit.value}" (read the version from manifest instead)`);
    }
  }
  return checked;
}

function checkRepo(root) {
  const manifestPath = path.join(root, "release-manifest.json");
  const manifest = readJsonFile(manifestPath);
  const errors = [];
  let manifestCount = 0;
  let derivedCount = 0;

  const trains = manifest.releaseTrains ?? {};
  for (const [trainName, train] of Object.entries(trains)) {
    const primaryPath = path.resolve(root, train.primary.path);
    const primaryVersion = readManifestVersion(primaryPath, train.primary.format);
    if (train.version !== primaryVersion) {
      errors.push(
        `release-manifest.json: releaseTrains.${trainName}.version="${train.version}" != ${train.primary.path} "${primaryVersion}"`,
      );
    }
    for (const entry of train.lockstep ?? []) {
      const filePath = path.resolve(root, entry.path);
      const display = path.relative(root, filePath).replace(/\\/g, "/");
      manifestCount++;
      let version;
      try {
        version = readManifestVersion(filePath, entry.format);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        continue;
      }
      if (version !== primaryVersion) {
        errors.push(`${display}: version "${version}" != lockstep core version "${primaryVersion}"`);
      }
    }
    derivedCount += validateDerived(root, root, train.derived, errors);
  }

  const packages = manifest.packages ?? {};
  for (const [pkgName, pkg] of Object.entries(packages)) {
    const baseDir = path.resolve(root, pkg.path);
    const primaryPath = path.resolve(baseDir, pkg.primary.path);
    const primaryDisplay = path.relative(root, primaryPath).replace(/\\/g, "/");
    let primaryVersion;
    try {
      primaryVersion = readManifestVersion(primaryPath, pkg.primary.format);
    } catch (error) {
      errors.push(`${pkgName}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (pkg.version !== primaryVersion) {
      errors.push(
        `release-manifest.json: packages.${pkgName}.version="${pkg.version}" != ${primaryDisplay} "${primaryVersion}"`,
      );
    }
    for (const entry of pkg.manifests ?? []) {
      const filePath = path.resolve(baseDir, entry.path);
      const display = path.relative(root, filePath).replace(/\\/g, "/");
      manifestCount++;
      let version;
      try {
        version = readManifestVersion(filePath, entry.format);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        continue;
      }
      if (version !== primaryVersion) {
        errors.push(`${display}: version "${version}" != primary "${primaryDisplay}" version "${primaryVersion}"`);
      }
    }
    derivedCount += validateDerived(root, baseDir, pkg.derived, errors);
  }

  if (errors.length > 0) {
    for (const error of errors) console.error(`sync-versions: ${error}`);
    console.error(`sync-versions: FAILED (${errors.length} issue${errors.length === 1 ? "" : "s"})`);
    return 1;
  }
  console.log(
    `sync-versions: OK (${manifestCount} manifest entries, ${derivedCount} derived files, ${Object.keys(trains).length} release train(s), ${Object.keys(packages).length} package(s))`,
  );
  return 0;
}

function syncRepo(root) {
  const manifestPath = path.join(root, "release-manifest.json");
  const manifest = readJsonFile(manifestPath);
  const changes = [];

  const trains = manifest.releaseTrains ?? {};
  for (const [trainName, train] of Object.entries(trains)) {
    const primaryPath = path.resolve(root, train.primary.path);
    const primaryVersion = readManifestVersion(primaryPath, train.primary.format);
    if (train.version !== primaryVersion) {
      train.version = primaryVersion;
      changes.push(`release-manifest.json: releaseTrains.${trainName}.version -> ${primaryVersion}`);
    }
    for (const entry of train.lockstep ?? []) {
      const filePath = path.resolve(root, entry.path);
      if (writeManifestVersion(filePath, entry.format, primaryVersion)) {
        changes.push(`${path.relative(root, filePath).replace(/\\/g, "/")}: version -> ${primaryVersion}`);
      }
    }
  }

  const packages = manifest.packages ?? {};
  for (const [pkgName, pkg] of Object.entries(packages)) {
    const baseDir = path.resolve(root, pkg.path);
    const primaryPath = path.resolve(baseDir, pkg.primary.path);
    const primaryVersion = readManifestVersion(primaryPath, pkg.primary.format);
    if (pkg.version !== primaryVersion) {
      pkg.version = primaryVersion;
      changes.push(`release-manifest.json: packages.${pkgName}.version -> ${primaryVersion}`);
    }
    for (const entry of pkg.manifests ?? []) {
      const filePath = path.resolve(baseDir, entry.path);
      if (writeManifestVersion(filePath, entry.format, primaryVersion)) {
        changes.push(`${path.relative(root, filePath).replace(/\\/g, "/")}: version -> ${primaryVersion}`);
      }
    }
  }

  if (changes.length > 0) {
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    for (const change of changes) console.log(`sync-versions: ${change}`);
    console.log(`sync-versions: synced ${changes.length} entr${changes.length === 1 ? "y" : "ies"}`);
  } else {
    console.log("sync-versions: all manifests already consistent");
  }
  return 0;
}

try {
  const { check, root } = parseArgs(process.argv.slice(2));
  process.exit(check ? checkRepo(root) : syncRepo(root));
} catch (error) {
  console.error(`sync-versions: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
