#!/usr/bin/env bun
/**
 * Read-only formal-docs drift verifier. Usage: bun scripts/verify-formal-docs.mjs --check [--root <dir>]
 * Asserts core-object/model symmetry, output-alphabet Γ, qual catalog, stale-claim absence,
 * shell spelling, and internal markdown links. Never writes to disk; exits 1 on drift.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const rootIdx = args.indexOf("--root");
const root = rootIdx >= 0 ? path.resolve(args[rootIdx + 1] ?? "") : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (!args.includes("--check") || !fs.existsSync(root)) {
  console.error("Usage: bun scripts/verify-formal-docs.mjs --check [--root <dir>]");
  process.exit(1);
}
const errors = [];
const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const core = await imp("packages/core-model/src/core-objects.ts");
const options = await imp("packages/core-model/src/options.ts");
const objects = new Map(core.CORE_OBJECTS.map((o) => [o.id, o]));
const models = new Map(core.COMPUTATIONAL_MODELS.map((m) => [m.id, m]));

for (const m of core.COMPUTATIONAL_MODELS) {
  for (const id of m.coreObjects) if (!objects.get(id)?.models.includes(m.id)) errors.push(`asymmetry: ${m.id}.coreObjects -> ${id}`);
}
for (const o of core.CORE_OBJECTS) {
  for (const mid of o.models) if (!models.get(mid)?.coreObjects.includes(o.id)) errors.push(`asymmetry: ${o.id}.models -> ${mid}`);
}
const gamma = objects.get("output-alphabet");
if (!gamma) errors.push("missing output-alphabet (Γ)");
for (const mid of ["moore", "mealy"]) {
  if (!gamma?.models.includes(mid) || !models.get(mid)?.coreObjects.includes("output-alphabet")) errors.push(`output-alphabet missing on ${mid}`);
  if (!models.get(mid)?.description.includes("(Q, Σ, Γ, δ, λ, q0)")) errors.push(`${mid} description missing 6-tuple`);
}
const qualIds = options.QUAL_CATALOG.map((q) => q.id).join(",");
if (qualIds !== "objective-quality,time-to-delivery,cost") errors.push(`QUAL_CATALOG drifted: ${qualIds}`);

const mdFiles = ["README.md"];
for (const dir of ["docs", "wiki"]) {
  if (fs.existsSync(path.join(root, dir))) for (const f of fs.readdirSync(path.join(root, dir))) if (f.endsWith(".md")) mdFiles.push(`${dir}/${f}`);
}
const stale = [
  [/\bquads?\b/i, "forbidden four-axis qual term"],
  [/moore-object-manifest\.test\.ts:190/, "stale manifest-test line 190 claim"],
  [/(?:edits?|modif(?:y|ies)|updates?)\s+(?:`?public\/)?`?canvas-svg\.js/i, "canvas-svg.js direct-edit claim"],
  [/\[::1\]:\*/, "stale IPv6 CSP wildcard directive"],
  [/MOORE_PUBLISH\s*=\s*push|`MOORE_PUBLISH`\s*\|\s*`push`/i, "stale MOORE_PUBLISH push default"],
  [/moore-session-photos/i, "personal photo repo string"],
  [/\(Q, Σ, δ, λ, q0\)/, "stale Moore 5-tuple"],
  [/data-shell="hollow-opencode"|\?panel=(?!s)/, "ambiguous shell/query spelling"],
];
for (const rel of mdFiles) {
  const text = fs.readFileSync(path.join(root, rel), "utf8");
  for (const [re, label] of stale) if (re.test(text)) errors.push(`${rel}: ${label}`);
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const raw = match[1];
    if (/^(?:https?:|mailto:|#)/i.test(raw)) continue;
    const target = raw.split("#")[0].split("?")[0];
    if (!target) continue;
    const dir = path.dirname(path.join(root, rel));
    const candidates = [path.resolve(dir, target)];
    if (rel.startsWith("wiki/") && !path.extname(target)) candidates.push(path.resolve(dir, `${target}.md`));
    if (!candidates.some((c) => fs.existsSync(c))) errors.push(`broken link: ${rel} -> ${raw}`);
  }
}
if (errors.length > 0) {
  for (const error of errors) console.error(`verify-formal-docs: ${error}`);
  console.error(`verify-formal-docs: FAILED (${errors.length} issue${errors.length === 1 ? "" : "s"})`);
  process.exit(1);
}
console.log(`verify-formal-docs: OK (${core.CORE_OBJECTS.length} core objects, ${core.COMPUTATIONAL_MODELS.length} models, ${mdFiles.length} markdown files)`);
