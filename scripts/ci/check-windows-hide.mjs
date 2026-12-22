#!/usr/bin/env bun
/**
 * Fail-closed static guard for Windows console-window flashing: every production
 * child_process / Bun.spawn* call site under packages/**, dev/**, and scripts/** must
 * pass `windowsHide: true`. Test fixtures are exempt only when annotated with
 * `windows-hide-guard: exempt-test-fixture`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(SELF_PATH), "..", "..");
const SCAN_ROOTS = ["packages", "dev", "scripts", "tests"];
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "data", "coverage", ".cache", "build"]);
const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?)$/i;
const PS1_EXT_RE = /\.ps1$/i;
const CHILD_PROCESS_FUNCS = new Set(["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync"]);
const BUN_SPAWN_RE = /\bBun\s*(?:\?\.)?\.\s*(?:spawnSync|spawn)\s*\(/g;
const BUN_BRACKET_SPAWN_RE = /\bBun\s*(?:\?\.)?\[\s*["'](?:spawnSync|spawn)["']\s*\]\s*\(/g;
const CHAINED_CHILD_PROCESS_RE = /\b(?:require\s*\(\s*["'](?:node:)?child_process["']\s*\)|(?:process\s*\.\s*)?getBuiltinModule\s*\(\s*["'](?:node:)?child_process["']\s*\)|import\s*\(\s*["'](?:node:)?child_process["']\s*\))\s*(?:\?\.)?\.\s*(spawnSync|spawn|execFileSync|execFile|execSync|exec)\s*\(/g;
const WRAPPER_SPAWN_RE = /\b(?:Bun\s*(?:\?\.)?\.\s*\$|execa(?:Sync|Command)?)\s*(?:\(|`)/g;
const IDENT_CALL_RE = /([A-Za-z_$][\w$]*)\s*\(/g;
const START_PROCESS_RE = /\bStart-Process\b/i;
const START_PROCESS_HIDDEN_RE = /-WindowStyle\s+(?:Hidden|Minimized)\b/i;
const INTERACTIVE_LAUNCH_ALLOW_RE = /windows-hide-guard:\s*allow-interactive-launch\b/i;
const TEST_FIXTURE_PATH_RE = /(?:^|\/)(?:tests?|__tests__|verification|e2e)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const EXEMPT_MARKER_RE = /^\s*\/\/\s*windows-hide-guard:\s*(?:exempt-test-fixture|exempt|ignore-test-fixture)\b/i;

function parseArgs(argv) {
  let root = DEFAULT_ROOT;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new Error("--root requires a directory");
      root = path.resolve(value);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: bun scripts/ci/check-windows-hide.mjs [--root <dir>] [--json]");
      process.exit(0);
    } else {
      throw new Error(`Unrecognized argument: ${arg}`);
    }
  }
  return { root, json };
}

function maskSource(source, { keepStrings = false } = {}) {
  const out = [];
  let state = "code";
  let quote = "";
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === "line-comment") {
      if (ch === "\n") {
        state = "code";
        out.push("\n");
      } else out.push(" ");
      continue;
    }
    if (state === "block-comment") {
      if (ch === "*" && next === "/") {
        out.push("  ");
        i += 1;
        state = "code";
      } else out.push(ch === "\n" ? "\n" : " ");
      continue;
    }
    if (state === "string") {
      if (ch === "\\") {
        out.push(keepStrings ? ch : " ");
        if (i + 1 < source.length) {
          out.push(keepStrings ? source[i + 1] : source[i + 1] === "\n" ? "\n" : " ");
          i += 1;
        }
        continue;
      }
      if (ch === quote) {
        state = "code";
        out.push(ch);
      } else out.push(keepStrings ? ch : ch === "\n" ? "\n" : " ");
      continue;
    }
    if (ch === "/" && next !== "/" && next !== "*") {
      const prev = source.slice(0, i).trimEnd();
      const prevChar = prev.slice(-1);
      const isRegexStart =
        prevChar === "" ||
        "=(:,[!&|?{};~+-*%^<>".includes(prevChar) ||
        /(?:^|\W)(?:return|typeof|case|do|else|in|of|yield|await)$/.test(prev);
      if (isRegexStart) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        for (; j < source.length; j += 1) {
          const rc = source[j];
          if (rc === "\\") {
            j += 1;
            continue;
          }
          if (rc === "[") inClass = true;
          else if (rc === "]") inClass = false;
          else if (rc === "/" && !inClass) {
            closed = true;
            break;
          } else if (rc === "\n") break;
        }
        if (closed) {
          out.push("/");
          for (let k = i + 1; k < j; k += 1) out.push(source[k] === "\n" ? "\n" : " ");
          out.push("/");
          i = j;
          continue;
        }
      }
    }
    if (ch === "/" && next === "/") {
      out.push("  ");
      i += 1;
      state = "line-comment";
      continue;
    }
    if (ch === "/" && next === "*") {
      out.push("  ");
      i += 1;
      state = "block-comment";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      state = "string";
      quote = ch;
      out.push(keepStrings ? ch : " ");
      continue;
    }
    out.push(ch);
  }
  return out.join("");
}

function collectChildProcessBindings(commentFreeSource) {
  const bare = new Set();
  const namespaces = new Set();
  const importRe = /import\s+([^;]+?)\s+from\s+(["'])(?:node:)?child_process\2/g;
  for (const match of commentFreeSource.matchAll(importRe)) {
    const clause = match[1];
    const named = /\{([^}]*)\}/.exec(clause);
    if (named) {
      for (const rawPart of named[1].split(",")) {
        const part = rawPart.trim();
        if (!part) continue;
        const [orig, alias] = part.split(/\s+as\s+/);
        if (CHILD_PROCESS_FUNCS.has(orig?.trim())) bare.add((alias ?? orig).trim());
      }
    }
    const nsMatch = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(clause);
    if (nsMatch) namespaces.add(nsMatch[1]);
    const defaultMatch = /^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause);
    if (defaultMatch && defaultMatch[1] !== "type") namespaces.add(defaultMatch[1]);
  }
  const reqNamedRe = /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\s*\(\s*["'](?:node:)?child_process["']\s*\)/g;
  for (const match of commentFreeSource.matchAll(reqNamedRe)) {
    for (const rawPart of match[1].split(",")) {
      const part = rawPart.trim();
      if (!part) continue;
      const [orig, alias] = part.split(":").map((x) => x.trim());
      if (CHILD_PROCESS_FUNCS.has(orig)) bare.add(alias || orig);
    }
  }
  const reqNsRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*["'](?:node:)?child_process["']\s*\)/g;
  for (const match of commentFreeSource.matchAll(reqNsRe)) namespaces.add(match[1]);
  const builtinNsRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:process\s*\.\s*)?getBuiltinModule\s*\(\s*["'](?:node:)?child_process["']\s*\)/g;
  for (const match of commentFreeSource.matchAll(builtinNsRe)) namespaces.add(match[1]);
  const dynamicImportNsRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?import\s*\(\s*["'](?:node:)?child_process["']\s*\)/g;
  for (const match of commentFreeSource.matchAll(dynamicImportNsRe)) namespaces.add(match[1]);
  return { bare, namespaces };
}

function extractCall(codeOnly, openParenIndex) {
  let depth = 0;
  for (let i = openParenIndex; i < codeOnly.length; i += 1) {
    const ch = codeOnly[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return codeOnly.slice(openParenIndex, i + 1);
    }
  }
  return codeOnly.slice(openParenIndex);
}

function splitTopLevelArgs(text) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "," && depth === 0) {
      args.push(text.slice(start, i));
      start = i + 1;
    }
  }
  args.push(text.slice(start));
  return args;
}

function hasSafeWindowsHideOptions(call, fnName) {
  if (!call.endsWith(")")) return false;
  const args = splitTopLevelArgs(call.slice(1, -1));
  while (args.length > 0 && args[args.length - 1].trim() === "") args.pop();
  if (args.length < 1) return false;
  // Bun.$/execa wrappers cannot express windowsHide; always reject.
  if (fnName === "Bun.$" || fnName.startsWith("execa")) return false;
  const options = args[args.length - 1].trim();
  if (!options.startsWith("{") || !options.endsWith("}")) return false;
  if (args.length === 1 && !/(?:^|,)\s*cmd\s*:/.test(options.slice(1, -1))) return false;
  const props = splitTopLevelArgs(options.slice(1, -1));
  let found = false;
  for (const rawProp of props) {
    const prop = rawProp.trim();
    if (!prop) continue;
    if (prop.startsWith("...")) return false;
    if (/^["']?windowsHide["']?\s*:\s*true$/.test(prop)) found = true;
  }
  return found;
}

function scanFile(absolutePath, relativePath) {
  const source = fs.readFileSync(absolutePath, "utf8");
  const hasExemptMarker = source.split(/\r?\n/).some((line) => EXEMPT_MARKER_RE.test(line));
  if (hasExemptMarker && TEST_FIXTURE_PATH_RE.test(relativePath)) {
    return { exempt: true, sites: 0, violations: [] };
  }
  const commentFree = maskSource(source, { keepStrings: true });
  const codeOnly = maskSource(source);
  const { bare, namespaces } = collectChildProcessBindings(commentFree);
  const sites = [];
  const violations = [];
  const seenStarts = new Set();

  const inspect = (startIndex, openParenIndex, caller) => {
    if (seenStarts.has(startIndex)) return;
    seenStarts.add(startIndex);
    const call = extractCall(codeOnly, openParenIndex);
    const line = source.slice(0, startIndex).split("\n").length;
    sites.push({ line, caller });
    if (!hasSafeWindowsHideOptions(call, caller)) {
      violations.push({
        file: relativePath,
        line,
        caller,
        call: call.replace(/\s+/g, " ").slice(0, 240),
      });
    }
  };

  const isCodeMatch = (match) => (codeOnly[match.index ?? 0] ?? " ") !== " ";
  for (const match of commentFree.matchAll(BUN_SPAWN_RE)) {
    if (!isCodeMatch(match)) continue;
    inspect(match.index ?? 0, (match.index ?? 0) + match[0].length - 1, "Bun.spawn");
  }
  for (const match of commentFree.matchAll(BUN_BRACKET_SPAWN_RE)) {
    if (!isCodeMatch(match)) continue;
    inspect(match.index ?? 0, (match.index ?? 0) + match[0].length - 1, "Bun.spawn");
  }
  for (const match of commentFree.matchAll(CHAINED_CHILD_PROCESS_RE)) {
    if (!isCodeMatch(match)) continue;
    inspect(match.index ?? 0, (match.index ?? 0) + match[0].length - 1, `chained.${match[1]}`);
  }
  for (const match of commentFree.matchAll(WRAPPER_SPAWN_RE)) {
    const startIndex = match.index ?? 0;
    if (!isCodeMatch(match)) continue;
    if (seenStarts.has(startIndex)) continue;
    seenStarts.add(startIndex);
    const openParenIndex = startIndex + match[0].length - 1;
    const call = match[0].endsWith("(") ? extractCall(codeOnly, openParenIndex) : match[0];
    const line = source.slice(0, startIndex).split("\n").length;
    sites.push({ line, caller: "wrapper" });
    violations.push({
      file: relativePath,
      line,
      caller: match[0].startsWith("Bun") ? "Bun.$" : /execa/.exec(match[0])?.[0] ?? "wrapper",
      call: call.replace(/\s+/g, " ").slice(0, 240),
    });
  }

  if (bare.size > 0 || namespaces.size > 0) {
    for (const match of codeOnly.matchAll(IDENT_CALL_RE)) {
      const name = match[1];
      const isFunc = CHILD_PROCESS_FUNCS.has(name);
      const isBareAlias = bare.has(name);
      if (!isFunc && !isBareAlias) continue;
      const startIndex = match.index ?? 0;
      const openParenIndex = startIndex + match[0].length - 1;
      const prefix = codeOnly.slice(Math.max(0, startIndex - 120), startIndex);
      const memberMatch = /([A-Za-z_$][\w$]*)\s*(?:\?\.)?\.\s*$/.exec(prefix);
      if (isBareAlias && !memberMatch) {
        inspect(startIndex, openParenIndex, name);
        continue;
      }
      if (isFunc && namespaces.size > 0 && memberMatch && namespaces.has(memberMatch[1])) {
        inspect(startIndex, openParenIndex, `${memberMatch[1]}.${name}`);
      }
    }
  }

  return { exempt: false, sites: sites.length, violations };
}

function scanPowerShell(absolutePath, relativePath) {
  const lines = fs.readFileSync(absolutePath, "utf8").split(/\r?\n/);
  const sites = [];
  const violations = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!START_PROCESS_RE.test(line)) continue;
    sites.push({ line: i + 1, caller: "Start-Process" });
    const previous = i > 0 ? lines[i - 1] : "";
    if (START_PROCESS_HIDDEN_RE.test(line)) continue;
    if (INTERACTIVE_LAUNCH_ALLOW_RE.test(line) || INTERACTIVE_LAUNCH_ALLOW_RE.test(previous)) continue;
    violations.push({
      file: relativePath,
      line: i + 1,
      caller: "Start-Process",
      call: line.trim().slice(0, 240),
    });
  }
  return { exempt: false, sites: sites.length, violations };
}

function walkSourceFiles(root) {
  const files = [];
  const roots = SCAN_ROOTS.map((segment) => path.join(root, segment)).filter((dir) => fs.existsSync(dir));
  if (roots.length === 0) throw new Error(`No scan roots (${SCAN_ROOTS.join(", ")}) found under ${root}`);
  const stack = [...roots];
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
        if (!SKIP_DIRS.has(entry.name)) stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (path.resolve(full) === SELF_PATH) continue;
      if (!SOURCE_EXT_RE.test(entry.name) && !PS1_EXT_RE.test(entry.name)) continue;
      files.push(full);
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

try {
  const { root, json } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`root directory not found: ${root}`);
  }
  const files = walkSourceFiles(root);
  let spawnSites = 0;
  let exemptFixtures = 0;
  const violations = [];
  for (const file of files) {
    const relativePath = path.relative(root, file).replace(/\\/g, "/");
    const result = PS1_EXT_RE.test(file) ? scanPowerShell(file, relativePath) : scanFile(file, relativePath);
    if (result.exempt) exemptFixtures += 1;
    spawnSites += result.sites;
    violations.push(...result.violations);
  }
  violations.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)));
  const summary = {
    ok: violations.length === 0,
    root,
    scannedFiles: files.length,
    spawnSites,
    exemptFixtures,
    violations,
  };
  if (json) {
    console.log(JSON.stringify(summary, null, 2));
  } else if (violations.length > 0) {
    for (const violation of violations) {
      console.error(`windows-hide-guard: ${violation.file}:${violation.line}: ${violation.caller} call missing windowsHide: true`);
    }
    console.error(`windows-hide-guard: FAILED (${violations.length} unguarded site${violations.length === 1 ? "" : "s"})`);
  } else {
    console.log(
      `windows-hide-guard: OK (${files.length} files scanned, ${spawnSites} spawn sites, 0 missing windowsHide, ${exemptFixtures} annotated test fixture${exemptFixtures === 1 ? "" : "s"} exempt)`,
    );
  }
  process.exit(violations.length === 0 ? 0 : 1);
} catch (error) {
  console.error(`windows-hide-guard: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
