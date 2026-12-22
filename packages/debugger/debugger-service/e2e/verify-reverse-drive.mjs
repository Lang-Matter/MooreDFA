#!/usr/bin/env bun
// windows-hide-guard: exempt-test-fixture
/**
 * Fail-Closed Playwright E2E Proof of Symmetric Reverse Driving (Claude Code CLI -> Moore Automaton UI).
 * Opens http://127.0.0.1:4129/ in real headless Chrome, executes CLI commands via
 * `bun debugger-service/cli.ts`, and asserts the live browser UI updates automatically
 * over SSE `state-sync` with 0 console/page errors and 0 horizontal overflow.
 */
import fs from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_MODULE) {
    return await import(process.env.PLAYWRIGHT_MODULE);
  }
  try {
    return await import("playwright");
  } catch {
    const fallback = path.join(os.homedir(), "Projects", "Workflow", "studio", "node_modules", "playwright", "index.mjs");
    if (fs.existsSync(fallback)) return await import(pathToFileURL(fallback).href);
    throw new Error("Playwright not found — install playwright or set PLAYWRIGHT_MODULE");
  }
}

const { chromium } = await loadPlaywright();

const ROOT = path.resolve(import.meta.dir, "..", "..");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();

const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));

await page.goto("http://127.0.0.1:4129/", { waitUntil: "networkidle" });
await page.waitForTimeout(400);

// 1. Assert default theme is Light Paper (matching user's golden Moore Automaton state)
const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
if (theme !== "light") throw new Error(`Expected default data-theme="light", got "${theme}"`);

// 2. Reverse-drive from Claude Code CLI: load Moore Machine B -> step on input 0 -> step on input 1
const r1 = spawnSync("bun", ["debugger-service/cli.ts", "preset.load", "--presetId", "moore-machine-b"], { cwd: ROOT, encoding: "utf8" });
if (r1.status !== 0) throw new Error(`CLI preset.load failed: ${r1.stderr}`);
await page.waitForFunction(() => document.getElementById("active-state-pill")?.textContent?.includes("Q4"), null, { timeout: 6000 });

const r2 = spawnSync("bun", ["debugger-service/cli.ts", "step", "--event", "0"], { cwd: ROOT, encoding: "utf8" });
if (r2.status !== 0) throw new Error(`CLI step 0 failed: ${r2.stderr}`);
await page.waitForFunction(() => document.getElementById("active-state-pill")?.textContent?.includes("Q2"), null, { timeout: 6000 });

const r3 = spawnSync("bun", ["debugger-service/cli.ts", "step", "--event", "1"], { cwd: ROOT, encoding: "utf8" });
if (r3.status !== 0) throw new Error(`CLI step 1 failed: ${r3.stderr}`);
await page.waitForFunction(() => document.getElementById("active-state-pill")?.textContent?.includes("Q3"), null, { timeout: 6000 });

const stateText = await page.locator("#active-state-pill").textContent();
const stepText = await page.locator("#step-counter").textContent();
const syncText = await page.locator("#frozen-badge").getAttribute("data-reverse-sync");
const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// Capture Release 1.0 visual proof on OMC Classic Ralph Automaton @ Step 1
spawnSync("bun", ["debugger-service/cli.ts", "preset.load", "--presetId", "omc-ralph-classic"], { cwd: ROOT, encoding: "utf8" });
spawnSync("bun", ["debugger-service/cli.ts", "step", "--event", "charter_ready"], { cwd: ROOT, encoding: "utf8" });
await page.waitForFunction(() => document.getElementById("active-state-pill")?.textContent?.includes("SPEC_LOCK"), null, { timeout: 6000 });
await page.setViewportSize({ width: 1440, height: 960 });
await page.waitForTimeout(350);
const shotPath = path.join(ROOT, ".omc", "state", "moore-release-1.0-proof.png");
fs.mkdirSync(path.dirname(shotPath), { recursive: true });
await page.screenshot({ path: shotPath, fullPage: true });

await page.setViewportSize({ width: 420, height: 720 });
await page.waitForTimeout(200);
const compactOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

await browser.close();

if (errors.length > 0 || desktopOverflow > 0 || compactOverflow > 0) {
  console.error(JSON.stringify({ ok: false, errors, desktopOverflow, compactOverflow }));
  process.exit(1);
}

console.log(JSON.stringify({
  ok: true,
  defaultTheme: theme,
  reverseDriveVerified: true,
  finalStatePill: stateText?.trim(),
  finalStepPill: stepText?.trim(),
  syncPill: syncText?.trim(),
  desktopOverflow,
  compactOverflow,
  consoleErrors: 0,
}, null, 2));
