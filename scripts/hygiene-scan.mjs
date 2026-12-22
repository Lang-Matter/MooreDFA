#!/usr/bin/env bun
/**
 * Read-only repository hygiene gate. Fails closed (exit 1) on:
 *   - hardcoded machine/personal paths (`C:/Users/...`, `/Users/...`, `/home/...`, `Projects/Workflow`,
 *     `Projects/repos`);
 *   - personal repository handle references (constructed at runtime, not stored literally);
 *   - credential-shaped secret tokens (GitHub, OpenAI/Anthropic/OpenRouter, AWS, Slack, Google,
 *     Atlassian, GitLab, JWT, private keys, quoted generic secret assignments).
 *
 * Generated/binary output and test/verification fixtures are intentionally excluded: test suites use
 * synthetic Windows user paths and fake tokens to exercise path/redaction behavior, and verification
 * snapshots record historical QA runs. Production source, scripts, configs, manifests, and docs are
 * always scanned.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(SELF_PATH), "..");

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".cache",
  "tests",
  "__tests__",
  "verification",
]);

const SKIP_FILES = new Set([
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

const SKIP_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".mp4",
  ".mov",
  ".sqlite",
  ".sqlite3",
  ".db",
]);

const RULES = [
  {
    id: "machine-path-windows-user",
    regex: /[A-Za-z]:[\\/]+Users[\\/]/i,
    secret: false,
  },
  {
    id: "machine-path-posix-user",
    regex: /(?:^|[^A-Za-z0-9:])[/](?:Users|home)[/]/,
    secret: false,
  },
  {
    id: "machine-path-projects-workflow",
    regex: /Projects[\\/]+(?:Workflow|repos)/i,
    secret: false,
  },
  {
    id: "personal-repo",
    regex: new RegExp(String.fromCharCode(122, 97, 99, 104, 97, 114, 121) + "-" + String.fromCharCode(99, 97, 118, 97, 110, 97, 117, 103, 104), "i"),
    secret: false,
  },
  {
    id: "secret-github-token",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}(?![A-Za-z0-9_])/,
    secret: true,
  },
  {
    id: "secret-github-pat",
    regex: /\bgithub_pat_[A-Za-z0-9_]{22,}(?![A-Za-z0-9_])/,
    secret: true,
  },
  {
    id: "secret-provider-api-key",
    regex: /\bsk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/,
    secret: true,
  },
  {
    id: "secret-aws-access-key",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/,
    secret: true,
  },
  {
    id: "secret-slack-token",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/,
    secret: true,
  },
  {
    id: "secret-google-api-key",
    regex: /\bAIza[0-9A-Za-z_-]{30,}(?![0-9A-Za-z_-])/,
    secret: true,
  },
  {
    id: "secret-gitlab-token",
    regex: /\bglpat-[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/,
    secret: true,
  },
  {
    id: "secret-atlassian-token",
    regex: /\bATATT3x[A-Za-z0-9_=-]{20,}(?![A-Za-z0-9_=-])/,
    secret: true,
  },
  {
    id: "secret-jwt",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/,
    secret: true,
  },
  {
    id: "secret-private-key",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
    secret: true,
  },
  {
    id: "secret-quoted-assignment",
    regex: /\b(?:api[_-]?key|apikey|secret|token|password|passwd|client_secret)\b\s*[:=]\s*["'][A-Za-z0-9._~+\/-]{24,}["']/i,
    secret: true,
  },
];

function parseArgs(argv) {
  let root = DEFAULT_ROOT;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new Error("--root requires a directory");
      root = path.resolve(value);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: bun scripts/hygiene-scan.mjs [--root <dir>] [--json]");
      process.exit(0);
    } else {
      throw new Error(`Unrecognized argument: ${arg}`);
    }
  }
  return { root, json };
}

function walkFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.endsWith(".egg-info")) continue;
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name === ".git" || entry.name === ".DS_Store") continue;
      if (SKIP_FILES.has(entry.name)) continue;
      if (/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(entry.name)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (SKIP_EXTENSIONS.has(ext)) continue;
      if (path.resolve(full) === SELF_PATH) continue;
      out.push(full);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function scanFile(root, filePath) {
  let buffer;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 2 * 1024 * 1024) return [];
    buffer = fs.readFileSync(filePath);
  } catch {
    return [];
  }
  if (buffer.includes(0)) return [];
  const text = buffer.toString("utf8");
  const lines = text.split(/\r?\n/);
  const findings = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of RULES) {
      const match = rule.regex.exec(line);
      if (!match) continue;
      const rel = path.relative(root, filePath).replace(/\\/g, "/");
      findings.push({
        file: rel,
        line: i + 1,
        rule: rule.id,
        snippet: rule.secret ? "<redacted>" : match[0],
      });
    }
  }
  return findings;
}

try {
  const { root, json } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`root directory not found: ${root}`);
  }
  const files = walkFiles(root);
  const findings = [];
  for (const file of files) {
    findings.push(...scanFile(root, file));
  }
  if (json) {
    console.log(JSON.stringify({ ok: findings.length === 0, root, scannedFiles: files.length, findings }, null, 2));
  } else if (findings.length > 0) {
    for (const finding of findings) {
      console.error(`hygiene-scan: ${finding.file}:${finding.line}: [${finding.rule}] ${finding.snippet}`);
    }
    console.error(`hygiene-scan: FAILED (${findings.length} finding${findings.length === 1 ? "" : "s"} in ${files.length} files)`);
  } else {
    console.log(`hygiene-scan: OK (${files.length} files scanned, 0 findings)`);
  }
  process.exit(findings.length === 0 ? 0 : 1);
} catch (error) {
  console.error(`hygiene-scan: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
