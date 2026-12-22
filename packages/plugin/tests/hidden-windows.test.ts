import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../opencode/lib/config.ts";

const ROOT = path.resolve(import.meta.dir, "..");

const SPAWN_CALL = /\b(?:Bun\.spawn|spawn|spawnSync|execFile|execFileSync|exec|execSync)\s*\(/g;

function extractCall(source: string, openParenIndex: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openParenIndex; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return source.slice(openParenIndex, i + 1);
    }
  }
  throw new Error(`unbalanced call starting at ${openParenIndex}`);
}

function spawnCallSites(): Array<{ file: string; line: number; call: string }> {
  const files = [
    path.join(ROOT, "opencode", "index.ts"),
    ...fs
      .readdirSync(path.join(ROOT, "opencode", "lib"))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => path.join(ROOT, "opencode", "lib", name)),
  ];
  const sites: Array<{ file: string; line: number; call: string }> = [];
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(SPAWN_CALL)) {
      const index = match.index ?? 0;
      const openParenIndex = index + match[0].length - 1;
      const line = source.slice(0, index).split("\n").length;
      sites.push({ file: path.relative(ROOT, file), line, call: extractCall(source, openParenIndex) });
    }
  }
  return sites;
}

describe("process spawning on Windows", () => {
  test("every Bun.spawn / spawn / execFile call site passes windowsHide: true", () => {
    const sites = spawnCallSites();
    expect(sites.length).toBeGreaterThanOrEqual(5);
    const missing = sites
      .filter((site) => !/windowsHide\s*:\s*true/.test(site.call))
      .map((site) => `${site.file}:${site.line}`);
    expect(missing).toEqual([]);
  });

  test("removed screenshot env knobs are neither exposed nor parsed", () => {
    const base = loadConfig({} as any) as Record<string, unknown>;
    expect("desktopFallback" in base).toBe(false);
    expect("playwrightModule" in base).toBe(false);
    const withKnobs = loadConfig({
      MOORE_DESKTOP_FALLBACK: "1",
      MOORE_PLAYWRIGHT_MODULE: "/tmp/evil-module.mjs",
    } as any) as Record<string, unknown>;
    expect("desktopFallback" in withKnobs).toBe(false);
    expect("playwrightModule" in withKnobs).toBe(false);
  });
});
