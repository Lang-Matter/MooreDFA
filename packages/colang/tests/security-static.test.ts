import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, sep } from "node:path";

const packageRoot = join(import.meta.dir, "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const allFiles = walk(packageRoot);
const srcDir = join(packageRoot, "src") + sep;
const srcFiles = allFiles.filter((file) => file.startsWith(srcDir) && file.endsWith(".ts"));
const srcText = srcFiles.map((file) => readFileSync(file, "utf8")).join("\n");

const forbiddenExtensions = new Set([".py", ".pyc", ".whl", ".onnx", ".safetensors", ".bin", ".pt", ".gguf", ".pkl", ".so", ".dll", ".exe"]);
const forbiddenBasenames = new Set(["pyproject.toml", "cargo.toml", "uv.lock", "dockerfile", "package-lock.json"]);

describe("static security and bloat guards", () => {
  test("package.json declares zero runtime dependencies", () => {
    const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      name?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.name).toBe("@moore-automata/colang");
    expect(Object.keys(pkg.dependencies ?? {})).toEqual([]);
  });

  test("no Python, weights, binaries or lockfiles are present", () => {
    for (const file of allFiles) {
      expect(forbiddenExtensions.has(extname(file).toLowerCase())).toBe(false);
      expect(forbiddenBasenames.has(basename(file).toLowerCase())).toBe(false);
      expect(file.includes(`${sep}node_modules${sep}`)).toBe(false);
    }
  });

  test("src/ stays under the 800-line budget", () => {
    expect(srcFiles.length).toBeGreaterThanOrEqual(5);
    let lines = 0;
    for (const file of srcFiles) {
      const content = readFileSync(file, "utf8");
      lines += content.replace(/\n$/, "").split("\n").length;
    }
    expect(lines).toBeLessThan(800);
  });

  test("src/ contains zero execution, IO or network tokens", () => {
    const forbiddenPatterns = [
      /\beval\s*\(/,
      /new\s+Function\b/,
      /node:vm\b/,
      /Bun\.spawn\b/,
      /child_process/,
      /node:fs\b/,
      /\bfetch\s*\(/,
      /\bWebSocket\b/,
      /\bimport\s*\(/,
      /\brequire\s*\(/,
      /\bprocess\./,
      /from\s+["']node:/,
    ];
    for (const pattern of forbiddenPatterns) {
      expect(pattern.test(srcText)).toBe(false);
    }
    expect(srcText).not.toContain("torch");
    expect(srcText).not.toContain("spacy");
    expect(srcText).not.toContain("annoy");
    expect(srcText).not.toContain("huggingface");
    expect(srcText).not.toContain("GUARD_CATALOG");
  });

  test("package files contain no personal machine paths", () => {
    const homeMarker = ["", "home", String.fromCharCode(122, 97, 99, 104, 97)].join("/");
    const windowsUsers = new RegExp(`C:[\\\\/]${["Us", "ers"].join("")}[\\\\/]`, "i");
    const textFiles = allFiles.filter((file) => [".ts", ".md", ".json", ""].includes(extname(file).toLowerCase()));
    for (const file of textFiles) {
      const content = readFileSync(file, "utf8");
      expect(content).not.toMatch(windowsUsers);
      expect(content).not.toContain(homeMarker);
    }
  });

  test("license, notice and third-party attribution files are present", () => {
    expect(existsSync(join(packageRoot, "LICENSE"))).toBe(true);
    expect(existsSync(join(packageRoot, "NOTICE"))).toBe(true);
    expect(existsSync(join(packageRoot, "THIRD_PARTY_NOTICES.md"))).toBe(true);
    expect(existsSync(join(packageRoot, "README.md"))).toBe(true);
    const license = readFileSync(join(packageRoot, "LICENSE"), "utf8");
    const notice = readFileSync(join(packageRoot, "NOTICE"), "utf8");
    const thirdParty = readFileSync(join(packageRoot, "THIRD_PARTY_NOTICES.md"), "utf8");
    expect(license).toContain("Apache License");
    expect(license).toContain("Version 2.0");
    expect(notice).toContain("NVIDIA-NeMo/Guardrails");
    expect(notice).toContain("7b101d48");
    expect(notice).toContain("Apache");
    expect(thirdParty).toContain("NVIDIA-NeMo/Guardrails");
    expect(thirdParty).toContain("Apache-2.0");
    expect(thirdParty).toContain("Pruned upstream scope");
  });
});
